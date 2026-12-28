"""The calendar: past sessions and planned workouts in one list, and its feed for other apps."""

from __future__ import annotations

import secrets
from collections.abc import Iterable
from datetime import UTC, date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from api.db.identity import Identity, current_identity, get_or_create_settings
from api.db.models import (
    ActivityDetail,
    AilmentEpisode,
    Objective,
    PlannedWorkout,
    UserSettings,
    WorkoutSession,
)
from api.db.session import get_db
from api.schemas.plan import CalendarEntry, FeedUrl
from api.services.ics import IcsEvent, build_calendar
from api.services.recurrence import expand_occurrences

router = APIRouter(prefix="/plan", tags=["plan"])


@router.get("/calendar", response_model=list[CalendarEntry])
def calendar(
    start: date = Query(...),
    end: date = Query(...),
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> list[CalendarEntry]:
    if end < start:
        raise HTTPException(400, "end must be on or after start")
    sessions = _session_entries(db, ident, start, end)
    planned = _planned_entries(db, ident, start, end, {e.id: e.status for e in sessions})
    # One workout is one entry: a session that fulfils a planned day shows as that day.
    fulfilled = {e.session_id for e in planned}
    entries = [
        *(e for e in sessions if e.id not in fulfilled),
        *_recurring_entries(db, ident, start, end),
        *planned,
        *_objective_entries(db, ident, start, end),
        *_ailment_entries(db, ident, start, end),
    ]
    entries.sort(key=lambda e: (e.date, 0 if e.kind == "session" else 1))
    return entries


def _bounds(start: date, end: date) -> tuple[datetime, datetime]:
    first = datetime.combine(start, time.min, tzinfo=UTC)
    return first, datetime.combine(end, time.max, tzinfo=UTC)


def _days_clipped(span_start: date, span_end: date, lo: date, hi: date) -> list[date]:
    """The days of a span inside ``[lo, hi]``, so that a band of many weeks stays within the
    visible grid."""
    a, b = max(span_start, lo), min(span_end, hi)
    return [a + timedelta(days=i) for i in range((b - a).days + 1)]


def _session_entries(db: Session, ident: Identity, start: date, end: date) -> list[CalendarEntry]:
    lo, hi = _bounds(start, end)
    now = datetime.now(UTC)

    def status(ws: WorkoutSession) -> str:
        if ws.ended_at is not None:
            return "completed"
        return "upcoming" if ws.started_at > now else "in_progress"

    sessions = db.scalars(
        select(WorkoutSession)
        .where(
            WorkoutSession.tenant_id == ident.tenant_id,
            WorkoutSession.user_id == ident.user_id,
            WorkoutSession.started_at >= lo,
            WorkoutSession.started_at <= hi,
        )
        .order_by(WorkoutSession.started_at)
    ).all()
    return [
        CalendarEntry(
            kind="session",
            date=ws.started_at.date(),
            id=ws.id,
            name=ws.name,
            status=status(ws),
            template_id=ws.template_id,
            exercise_count=len(ws.exercises),
            session_type=ws.session_type,
        )
        for ws in sessions
    ]


def _recurring_entries(db: Session, ident: Identity, start: date, end: date) -> list[CalendarEntry]:
    """Weekly activities on the days that have no row of their own yet.

    The query has no date limit: a template from months ago still falls in this window. Its first
    day, and each day already logged (``recurrence_source_id``), are in ``_session_entries``.
    """
    lo, hi = _bounds(start, end)
    recurring = db.scalars(
        select(WorkoutSession)
        .join(ActivityDetail, ActivityDetail.session_id == WorkoutSession.id)
        .where(
            WorkoutSession.tenant_id == ident.tenant_id,
            WorkoutSession.user_id == ident.user_id,
            WorkoutSession.session_type == "activity",
            ActivityDetail.recurrence == "weekly",
        )
    ).all()
    entries: list[CalendarEntry] = []
    for template in recurring:
        first = template.started_at.date()
        logged = db.scalars(
            select(WorkoutSession.started_at).where(
                WorkoutSession.recurrence_source_id == template.id,
                WorkoutSession.started_at >= lo,
                WorkoutSession.started_at <= hi,
            )
        ).all()
        has_row = {first, *(at.date() for at in logged)}
        entries += [
            CalendarEntry(
                kind="session",
                date=day,
                id=template.id,
                name=template.name,
                status="upcoming",
                session_type="activity",
                virtual=True,
            )
            for day, _ in expand_occurrences(first, None, "weekly", start, end)
            if day not in has_row
        ]
    return entries


def _planned_entries(
    db: Session, ident: Identity, start: date, end: date, session_status: dict[int, str]
) -> list[CalendarEntry]:
    names = {
        oid: name
        for oid, name in db.execute(
            select(Objective.id, Objective.name).where(
                Objective.tenant_id == ident.tenant_id, Objective.user_id == ident.user_id
            )
        ).all()
    }
    planned = db.scalars(
        select(PlannedWorkout)
        .where(
            PlannedWorkout.tenant_id == ident.tenant_id,
            PlannedWorkout.user_id == ident.user_id,
            PlannedWorkout.scheduled_date >= start,
            PlannedWorkout.scheduled_date <= end,
        )
        .order_by(PlannedWorkout.scheduled_date)
    ).all()
    entries: list[CalendarEntry] = []
    for pw in planned:
        # A fulfilled day shows on the day of its session: Thursday's workout done on Friday marks
        # Friday. ``scheduled_date`` itself stays, because the coach's week grid reads it.
        linked = db.get(WorkoutSession, pw.session_id) if pw.session_id is not None else None
        entries.append(
            CalendarEntry(
                kind="planned",
                date=linked.started_at.date() if linked is not None else pw.scheduled_date,
                id=pw.id,
                name=pw.name,
                # The session's live status: ``pw.status`` is 'completed' from the moment it starts.
                status=session_status.get(pw.session_id, pw.status),
                program_id=pw.program_id,
                template_id=pw.template_id,
                objective_id=pw.objective_id,
                objective_name=names.get(pw.objective_id),
                exercise_count=len(pw.exercises),
                session_id=pw.session_id,
                rescheduled_from=pw.rescheduled_from,
            )
        )
    return entries


def _objective_entries(db: Session, ident: Identity, start: date, end: date) -> list[CalendarEntry]:
    """A dated objective as its own band, like in the feed: the training block from its first
    planned day to the target day, then the target day and the days of the event."""
    # Over all planned work, not only this window, so a block that began earlier shows at the edge.
    block_start = {
        oid: first
        for oid, first in db.execute(
            select(PlannedWorkout.objective_id, func.min(PlannedWorkout.scheduled_date))
            .where(
                PlannedWorkout.tenant_id == ident.tenant_id,
                PlannedWorkout.user_id == ident.user_id,
                PlannedWorkout.objective_id.is_not(None),
            )
            .group_by(PlannedWorkout.objective_id)
        ).all()
    }
    entries: list[CalendarEntry] = []
    for o in _dated_objectives(db, ident.tenant_id, ident.user_id):
        days = [
            ("objective", "peak" if d == o.target_date else "event", d)
            for d in _days_clipped(o.target_date, o.event_end_date or o.target_date, start, end)
        ]
        first = block_start.get(o.id)
        if first is not None and first < o.target_date:
            block = _days_clipped(first, o.target_date, start, end)
            days += [("objective_block", "block", d) for d in block]
        entries += [
            CalendarEntry(
                kind=kind,
                date=d,
                id=o.id,
                name=o.name,
                status=status,
                objective_id=o.id,
                objective_name=o.name,
            )
            for kind, status, d in days
        ]
    return entries


def _ailment_entries(db: Session, ident: Identity, start: date, end: date) -> list[CalendarEntry]:
    """An open ailment ends today, not in the future: unlike a training block it is not planned."""
    today = datetime.now(UTC).date()
    ailments = db.scalars(
        select(AilmentEpisode).where(
            AilmentEpisode.tenant_id == ident.tenant_id,
            AilmentEpisode.user_id == ident.user_id,
            AilmentEpisode.onset_date <= end,
            or_(AilmentEpisode.resolved_at.is_(None), AilmentEpisode.resolved_at >= start),
        )
    ).all()
    return [
        CalendarEntry(kind="ailment", date=d, id=ep.id, name=ep.label, status=ep.status)
        for ep in ailments
        for d in _days_clipped(ep.onset_date, ep.resolved_at or today, start, end)
    ]


def _dated_objectives(db: Session, tenant_id: str, user_id: str) -> Iterable[Objective]:
    return db.scalars(
        select(Objective)
        .where(
            Objective.tenant_id == tenant_id,
            Objective.user_id == user_id,
            Objective.kind == "dated",
            Objective.target_date.is_not(None),
        )
        .order_by(Objective.target_date)
    ).all()


# --------------------------------------------------------------------------- #
# ICS calendar feed (subscribe from Google / Apple Calendar — read-only overlay)
# --------------------------------------------------------------------------- #
@router.get("/feed-url", response_model=FeedUrl)
def feed_url(
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> FeedUrl:
    """The user's subscribe URL, minting the unguessable feed token on first use."""
    us = get_or_create_settings(db, ident)
    if not us.feed_token:
        us.feed_token = secrets.token_urlsafe(24)
        db.commit()
    return FeedUrl(token=us.feed_token, ics_path=f"/app/api/plan/feed/{us.feed_token}.ics")


@router.post("/feed-url/rotate", response_model=FeedUrl)
def rotate_feed_url(
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> FeedUrl:
    """Rotate the token (invalidates any previously-shared feed URL)."""
    us = get_or_create_settings(db, ident)
    us.feed_token = secrets.token_urlsafe(24)
    db.commit()
    return FeedUrl(token=us.feed_token, ics_path=f"/app/api/plan/feed/{us.feed_token}.ics")


def _describe_planned(pw: PlannedWorkout, unit: str) -> str:
    lines: list[str] = []
    for pe in pw.exercises:
        name = pe.exercise.name
        if pe.target_duration_seconds:
            lines.append(f"{name}: {pe.target_sets or '?'}×{pe.target_duration_seconds}s")
        else:
            weight = f" @ {pe.target_weight}{unit}" if pe.target_weight is not None else ""
            lines.append(f"{name}: {pe.target_sets or '?'}×{pe.target_reps or '?'}{weight}")
    return "\n".join(lines) or (pw.notes or "")


def _describe_objective(o: Objective) -> str:
    bits = ["Target / peak day"]
    if o.sport:
        bits.append(f"sport: {o.sport}")
    return " · ".join(bits)


def _describe_session(ws: WorkoutSession) -> str:
    parts: list[str] = []
    for se in ws.exercises:
        working = [s for s in se.sets if not s.is_warmup and s.reps]
        if working:
            top = max(working, key=lambda s: s.weight or 0)
            suffix = f", top {top.weight}×{top.reps}" if top.weight else ""
            parts.append(f"{se.exercise.name}: {len(working)} sets{suffix}")
        else:
            parts.append(se.exercise.name)
    return "\n".join(parts)


@router.get("/feed/{token}.ics")
def calendar_feed(
    token: str,
    db: Session = Depends(get_db),
) -> Response:
    """Public, UNAUTHENTICATED iCalendar feed (the token is the credential).

    Calendar apps fetch this anonymously and overlay the events; read-only. Google
    re-polls every ~8-24h, so updates are not instant — that's a subscription limit.
    """
    us = db.scalar(select(UserSettings).where(UserSettings.feed_token == token))
    if us is None:
        raise HTTPException(404, "Feed not found")
    now = datetime.now(UTC)

    events: list[IcsEvent] = []

    # User's dated objectives — drive the per-workout labels + the season bands.
    objectives = _dated_objectives(db, us.tenant_id, us.user_id)
    obj_by_id = {o.id: o for o in objectives}

    planned = db.scalars(
        select(PlannedWorkout)
        .where(
            PlannedWorkout.tenant_id == us.tenant_id,
            PlannedWorkout.user_id == us.user_id,
        )
        .order_by(PlannedWorkout.scheduled_date)
    ).all()
    block_span: dict[int, tuple[date, date]] = {}  # objective_id -> (first, last) day
    for pw in planned:
        done = pw.status == "completed"
        desc = _describe_planned(pw, us.weight_unit)
        obj = obj_by_id.get(pw.objective_id)
        if obj is not None:
            desc = f"For: {obj.name}\n{desc}" if desc else f"For: {obj.name}"
            lo, hi = block_span.get(obj.id, (pw.scheduled_date, pw.scheduled_date))
            block_span[obj.id] = (min(lo, pw.scheduled_date), max(hi, pw.scheduled_date))
        events.append(
            IcsEvent(
                uid=f"planned-{pw.id}@vires.nousergon.ai",
                start=pw.scheduled_date,
                summary=("✓ " if done else "") + (pw.name or "Workout"),
                description=desc,
                dtstamp=pw.created_at or now,
            )
        )

    # Ad-hoc finished sessions (planned ones already appear above via their plan).
    sessions = db.scalars(
        select(WorkoutSession)
        .where(
            WorkoutSession.tenant_id == us.tenant_id,
            WorkoutSession.user_id == us.user_id,
            WorkoutSession.planned_workout_id.is_(None),
            WorkoutSession.ended_at.is_not(None),
        )
        .order_by(WorkoutSession.started_at)
    ).all()
    for ws in sessions:
        events.append(
            IcsEvent(
                uid=f"session-{ws.id}@vires.nousergon.ai",
                start=ws.started_at.date(),
                summary="✓ " + (ws.name or "Workout"),
                description=_describe_session(ws),
                dtstamp=ws.ended_at or ws.started_at,
            )
        )

    # Season bands per dated objective: the training BLOCK (prep span, when there
    # are workouts attributed to it) and the EVENT/peak itself (a multi-day band
    # when it has an event window, else a single-day marker).
    for o in objectives:
        stamp = o.updated_at or o.created_at or now
        span = block_span.get(o.id)
        if span is not None:
            sport = f" — {o.sport}" if o.sport else ""
            events.append(
                IcsEvent(
                    uid=f"objective-block-{o.id}@vires.nousergon.ai",
                    start=span[0],
                    end=o.target_date,
                    summary=f"🏋 {o.name}{sport} block",
                    description=f"Training block building toward {o.name}.",
                    dtstamp=stamp,
                )
            )
        events.append(
            IcsEvent(
                uid=f"objective-{o.id}@vires.nousergon.ai",
                start=o.target_date,
                end=o.event_end_date,  # None => single-day peak (as before)
                summary=f"🎯 {o.name}",
                description=_describe_objective(o),
                dtstamp=stamp,
            )
        )

    ics = build_calendar("Vires Workouts", events)
    return Response(content=ics, media_type="text/calendar; charset=utf-8")
