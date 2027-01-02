"""Planned workouts and programs. Starting a planned workout seeds a live session from its
prescription and links the two. The calendar that shows them is ``calendar.py``."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from api.db.identity import Identity, current_identity
from api.db.models import (
    Exercise,
    PlannedExercise,
    PlannedWorkout,
    Program,
    SessionExercise,
    SetEntry,
    WorkoutSession,
    WorkoutTemplate,
)
from api.db.session import get_db
from api.routers.workouts import _session_out  # canonical session serializer
from api.schemas.plan import (
    PlannedWorkoutCreate,
    PlannedWorkoutOut,
    PlannedWorkoutUpdate,
    ProgramSummary,
)
from api.schemas.workout import WorkoutSessionOut
from api.serializers import dumbbell_seed_weight, program_coach_summary, to_planned_workout_out
from api.services.ailments import exercise_notes_with_gate, open_ailment_flags
from api.services.coach.ailment_gate import blocking_flags, relevant_ailment_flags
from api.services.reschedule import reschedule_missed

router = APIRouter(prefix="/plan", tags=["plan"])

_VALID_STATUS = {"planned", "completed", "skipped"}


def _now() -> datetime:
    return datetime.now(UTC)


def _get_planned(db: Session, planned_id: int, ident: Identity) -> PlannedWorkout:
    pw = db.get(PlannedWorkout, planned_id)
    if pw is None or pw.tenant_id != ident.tenant_id or pw.user_id != ident.user_id:
        raise HTTPException(404, "Planned workout not found")
    return pw


def _get_program(db: Session, program_id: int, ident: Identity) -> Program:
    p = db.get(Program, program_id)
    if p is None or p.tenant_id != ident.tenant_id or p.user_id != ident.user_id:
        raise HTTPException(404, "Program not found")
    return p


# --------------------------------------------------------------------------- #
# planned workout CRUD + start
# --------------------------------------------------------------------------- #
def _resolve_planned_exercises(
    db: Session, items, ident: Identity
) -> list[PlannedExercise]:
    out: list[PlannedExercise] = []
    for idx, item in enumerate(items):
        ex = db.get(Exercise, item.exercise_id)
        if ex is None or (ex.tenant_id is not None and ex.tenant_id != ident.tenant_id):
            raise HTTPException(400, f"Unknown exercise_id {item.exercise_id}")
        out.append(
            PlannedExercise(
                exercise_id=item.exercise_id,
                order_index=idx,
                target_sets=item.target_sets,
                target_reps=item.target_reps,
                target_weight=item.target_weight,
                target_duration_seconds=item.target_duration_seconds,
                rest_seconds=item.rest_seconds,
                notes=item.notes,
            )
        )
    return out


@router.post("/planned", response_model=PlannedWorkoutOut, status_code=201)
def create_planned(
    body: PlannedWorkoutCreate,
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> PlannedWorkoutOut:
    """Manually schedule one workout (optionally seeded from a routine)."""
    name = body.name
    exercises: list[PlannedExercise] = []
    if body.template_id is not None:
        tpl = db.get(WorkoutTemplate, body.template_id)
        if tpl is None or tpl.tenant_id != ident.tenant_id or tpl.user_id != ident.user_id:
            raise HTTPException(404, "Template not found")
        name = name or tpl.name
        exercises = [
            PlannedExercise(
                exercise_id=te.exercise_id,
                order_index=te.order_index,
                target_sets=te.target_sets,
                target_reps=te.target_reps,
                target_weight=te.target_weight,
                target_duration_seconds=te.target_duration_seconds,
                rest_seconds=te.rest_seconds,
                notes=te.notes,
            )
            for te in tpl.exercises
        ]
    pw = PlannedWorkout(
        tenant_id=ident.tenant_id,
        user_id=ident.user_id,
        template_id=body.template_id,
        scheduled_date=body.scheduled_date,
        name=name or "Workout",
        notes=body.notes,
        status="planned",
        created_by="user",
        exercises=exercises,
    )
    db.add(pw)
    db.commit()
    db.refresh(pw)
    return to_planned_workout_out(pw)


@router.get("/planned/{planned_id}", response_model=PlannedWorkoutOut)
def get_planned(
    planned_id: int,
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> PlannedWorkoutOut:
    return to_planned_workout_out(_get_planned(db, planned_id, ident))


@router.patch("/planned/{planned_id}", response_model=PlannedWorkoutOut)
def update_planned(
    planned_id: int,
    body: PlannedWorkoutUpdate,
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> PlannedWorkoutOut:
    pw = _get_planned(db, planned_id, ident)
    if body.scheduled_date is not None:
        pw.scheduled_date = body.scheduled_date
    if body.name is not None:
        pw.name = body.name.strip()
    if body.notes is not None:
        pw.notes = body.notes
    if body.status is not None:
        if body.status not in _VALID_STATUS:
            raise HTTPException(400, f"status must be one of {sorted(_VALID_STATUS)}")
        pw.status = body.status
    if body.exercises is not None:
        pw.exercises = _resolve_planned_exercises(db, body.exercises, ident)
    db.commit()
    db.refresh(pw)
    return to_planned_workout_out(pw)


@router.delete("/planned/{planned_id}", status_code=204)
def delete_planned(
    planned_id: int,
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> Response:
    db.delete(_get_planned(db, planned_id, ident))
    db.commit()
    return Response(status_code=204)


@router.post("/planned/{planned_id}/start", response_model=WorkoutSessionOut, status_code=201)
def start_planned(
    planned_id: int,
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> WorkoutSessionOut:
    """Seed a live session from the planned prescription; link + mark completed.

    Same-day ailment gate (deterministic, no LLM): a lower-
    body/knee episode at severity >=8 blocks the start outright (409); at
    severity >=5 the affected exercises get a ``notes`` warning but the
    session still starts. See api.services.coach.ailment_gate.
    """
    pw = _get_planned(db, planned_id, ident)

    # Idempotent: if already started, return the existing session.
    if pw.session_id is not None:
        existing = db.get(WorkoutSession, pw.session_id)
        if existing is not None:
            return _session_out(db, ident, existing)

    all_flags = relevant_ailment_flags(open_ailment_flags(db, ident))
    blocking = blocking_flags(all_flags)
    if blocking:
        names = ", ".join(f"{f.label} ({f.severity}/10)" for f in blocking)
        raise HTTPException(
            409,
            f"Training is paused for this lower-body/knee ailment: {names}. "
            "Log an improved check-in or resolve the ailment before starting.",
        )

    ws = WorkoutSession(
        tenant_id=ident.tenant_id,
        user_id=ident.user_id,
        name=pw.name,
        started_at=_now(),
        template_id=pw.template_id,
        planned_workout_id=pw.id,
        exercises=[
            SessionExercise(
                exercise_id=pe.exercise_id,
                order_index=pe.order_index,
                target_sets=pe.target_sets,
                target_reps=pe.target_reps,
                target_weight=dumbbell_seed_weight(pe.target_weight, pe.exercise.equipment),
                target_duration_seconds=pe.target_duration_seconds,
                rest_seconds=pe.rest_seconds,
                notes=exercise_notes_with_gate(pe.exercise_id, pe.exercise, pe.notes, all_flags),
            )
            for pe in pw.exercises
        ],
    )
    db.add(ws)
    db.commit()
    db.refresh(ws)

    # Pre-create planned set rows straight from the coach's prescription (NOT
    # last-performance — the prescription already encodes this week's progression).
    for se in ws.exercises:
        n = se.target_sets or 0
        if n <= 0 or se.sets:
            continue
        timed = se.exercise.is_timed
        for i in range(n):
            db.add(
                SetEntry(
                    session_exercise_id=se.id,
                    client_uuid=str(uuid.uuid4()),
                    set_number=i + 1,
                    reps=None if timed else se.target_reps,
                    weight=None if timed else se.target_weight,
                    duration_seconds=se.target_duration_seconds if timed else None,
                    completed_at=None,
                )
            )

    pw.status = "completed"
    pw.session_id = ws.id
    db.commit()
    db.refresh(ws)
    return _session_out(db, ident, ws)


@router.post("/reschedule-missed", response_model=list[PlannedWorkoutOut])
def reschedule_missed_workouts(
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> list[PlannedWorkoutOut]:
    """Mechanically slide missed workouts (planned, never started, date in
    the past) onto the next day that's actually fit to train on — no LLM
    call, no confirmation, always-on. "The coach" quietly keeps the calendar
    current; see ``api.services.reschedule`` for the recovery-aware landing
    logic (never adjacent to a hard athletic-calendar event, prefers spacing
    from other planned workouts). Distinct from the macro replan flow
    (``api.services.coach.replan``), which proposes restructuring a whole
    season and requires explicit user confirm.

    Idempotent: once a workout is moved to today-or-later it no longer
    matches the "missed" predicate, so calling this repeatedly (React
    StrictMode double-invoke, remounting the Plan tab) is a cheap no-op
    after the first real move — the frontend calls it unconditionally on
    every Plan-page mount.
    """
    moved = reschedule_missed(db, ident, date.today())
    return [to_planned_workout_out(pw) for pw in moved]


# --------------------------------------------------------------------------- #
# programs
# --------------------------------------------------------------------------- #
@router.get("/programs", response_model=list[ProgramSummary])
def list_programs(
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> list[ProgramSummary]:
    programs = db.scalars(
        select(Program)
        .where(Program.tenant_id == ident.tenant_id, Program.user_id == ident.user_id)
        .order_by(Program.created_at.desc())
    ).all()
    out: list[ProgramSummary] = []
    for p in programs:
        completed = sum(1 for pw in p.planned_workouts if pw.status == "completed")
        out.append(
            ProgramSummary(
                id=p.id,
                name=p.name,
                goal_text=p.goal_text,
                coach_summary=program_coach_summary(p),
                objective_id=p.objective_id,
                start_date=p.start_date,
                end_date=p.end_date,
                status=p.status,
                planned_count=len(p.planned_workouts),
                completed_count=completed,
            )
        )
    return out


@router.delete("/programs/{program_id}", status_code=204)
def delete_program(
    program_id: int,
    db: Session = Depends(get_db),
    ident: Identity = Depends(current_identity),
) -> Response:
    db.delete(_get_program(db, program_id, ident))
    db.commit()
    return Response(status_code=204)
