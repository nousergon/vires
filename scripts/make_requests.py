"""Writes `test/answers/sample.sql` and `requests.json`: an invented database, and what this Python
server answers when it is asked for everything the app needs, one part of the app after the other.

Each part starts from the sample again. Its requests come one minute apart, by a clock that
stands still while one is answered. `saved` is every table that the part changed, as it is at the
end, so the TypeScript version proves with the same file that this one can read what it saves.
`scripts/make_answers.py` says when to run it and when it goes.
"""

from __future__ import annotations

import json
import sqlite3
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

from fastapi import Header
from fastapi.testclient import TestClient
from freezegun import freeze_time
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from api.db import seed
from api.db.identity import Identity, current_identity
from api.db.models import Tenant, User
from api.db.session import get_db
from api.main import app
from api.schemas.coach import ProgramSpec

START = datetime(2028, 5, 10, 9, 0, tzinfo=UTC)  # a Wednesday
SAMPLE_UUID = "aaaaaaaa-0000-4000-8000-000000000001"
REPLAY_UUID = "bbbbbbbb-0000-4000-8000-000000000001"
EXERCISES = (
    "Barbell Squat", "Barbell Full Squat", "Leg Press", "Romanian Deadlift", "Barbell Deadlift",
    "Sumo Deadlift", "Dumbbell Lunges", "Standing Military Press", "Dumbbell Shoulder Press",
    "Barbell Bench Press - Medium Grip", "Dumbbell Bench Press", "Pushups", "Pullups", "Chin-Up",
    "Wide-Grip Lat Pulldown", "Bent Over Barbell Row", "Seated Cable Rows", "Barbell Curl",
    "Plank", "Farmer's Walk",
)  # fmt: skip


class _Search:
    """The new version searches in the phone, so nothing of the old search is recorded."""

    def __getattr__(self, name: str) -> Any:
        return lambda *args, **kwargs: [] if name == "search" else None


class Server:
    def __init__(self, file: Path) -> None:
        self.now = START
        self.engine = create_engine(f"sqlite:///{file}", connect_args={"check_same_thread": False})
        self.sessions = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        self.model: list[dict] = []
        app.openapi()  # builds every address with the real date, before freezegun replaces it
        self.client = TestClient(app)

    def ask(self, method: str, path: str, body: Any = None, user: str = "one") -> Any:
        with freeze_time(self.now):
            answer = self.client.request(
                method, f"/app/api{path}", json=body, headers={"X-User": user}
            )
        return answer

    def do(self, method: str, path: str, body: Any = None, user: str = "one") -> Any:
        """A step of the sample, which has to work."""
        answer = self.ask(method, path, body, user)
        assert answer.is_success, (method, path, answer.status_code, answer.text)
        self.now += timedelta(minutes=1)
        return answer.json() if answer.content else None


@contextmanager
def serving(sql: str) -> Iterator[tuple[Server, sqlite3.Connection]]:
    with tempfile.TemporaryDirectory() as folder:
        file = Path(folder) / "sample.db"
        db = sqlite3.connect(file)
        db.executescript(sql)
        server = Server(file)

        def session() -> Iterator[Any]:
            with server.sessions() as opened:
                yield opened

        def who(x_user: str = Header()) -> Identity:
            return Identity(tenant_id=x_user, user_id=x_user)

        kept = dict(app.dependency_overrides)
        app.dependency_overrides.update({get_db: session, current_identity: who})
        try:
            with (
                patch("api.routers.exercises.get_search_service", _Search),
                patch("api.services.coach.context.get_search_service", _Search),
                patch(
                    "api.routers.coach.generate_spec",
                    lambda *args, **kwargs: ProgramSpec.model_validate(server.model.pop(0)),
                ),
            ):
                yield server, db
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(kept)
            server.engine.dispose()
            db.close()


def _tables(db: sqlite3.Connection) -> list[str]:
    found = db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE "
        "'exercises\\_fts\\_%' ESCAPE '\\' AND name != 'alembic_version' ORDER BY name"
    )
    return [name for (name,) in found]


def _recorded(row: dict) -> dict:
    """Keep only the two set identities supplied by the sample."""
    if "client_uuid" in row and row["client_uuid"] not in (SAMPLE_UUID, REPLAY_UUID):
        row["client_uuid"] = None
    return row


def _rows(db: sqlite3.Connection, table: str) -> list[dict]:
    kinds = {c[1]: c[2] for c in db.execute(f"PRAGMA table_info({table})")}
    names = (["rowid"] if table == "exercises_fts" else []) + list(kinds)
    return [
        _recorded(
            {
                name: json.loads(value)
                if kinds.get(name) == "JSON" and value is not None
                else value
                for name, value in zip(names, row, strict=True)
            }
        )
        for row in db.execute(f"SELECT {', '.join(names)} FROM {table} ORDER BY 1")
    ]


def _plan(**fields: Any) -> dict:
    """What the model answers."""
    return {
        "name": "Eight invented weeks",
        "start_date": "2028-04-17",
        "duration_weeks": 8,
        "schedule": [
            {"template_id": 1, "weekday": "monday"},
            {"template_id": 2, "weekday": "thursday"},
        ],
        "progressions": [
            {"template_id": 1, "exercise_id": 1,
             "weight": {"mode": "linear", "start": 200, "end": 235}},
            {"template_id": 2, "reps": {"mode": "linear", "start": 10, "end": 6}},
        ],
        "deload_weeks": [4],
        "coach_summary": "Heavier legs before the invented hike.",
        **fields,
    }  # fmt: skip


def make_sample(tables: str) -> str:
    """Six weeks of an invented user, entered through the server itself, and a little of another."""
    known = {r["name"]: r for r in seed._load_seed()}
    catalog = [{**known[n], "instructions": known[n]["instructions"][:1]} for n in EXERCISES]
    with serving(tables) as (server, db):
        server.now = START - timedelta(days=42)
        with (
            freeze_time(server.now),
            server.sessions() as session,
            patch.object(seed, "_load_seed", lambda: catalog),
            patch.object(seed, "ensure_dev_identity", lambda session: None),
            patch("builtins.print"),
        ):
            seed.seed(session)
            for user in ("one", "two"):
                session.add(Tenant(id=user, name=user))
                session.add(
                    User(id=user, tenant_id=user, email=f"{user}@example.com",
                         display_name=f"User {user}", identity_user_id=f"sign-in-{user}")
                )  # fmt: skip
            session.commit()
        _live(server)
        db.commit()
        db.row_factory = sqlite3.Row
        lines = [tables]
        for table in _tables(db):
            for row in db.execute(
                f"SELECT {'rowid, *' if table == 'exercises_fts' else '*'} FROM {table} ORDER BY 1"
            ).fetchall():
                values = ", ".join(
                    db.execute("SELECT quote(?)", (v,)).fetchone()[0]
                    for v in _recorded(dict(row)).values()
                )
                names = " (rowid, name, keywords)" if table == "exercises_fts" else ""
                lines.append(f"INSERT INTO {table}{names} VALUES ({values});\n")
    return "PRAGMA foreign_keys = OFF;\n" + "".join(lines) + "PRAGMA foreign_keys = ON;\n"


def _live(server: Server) -> None:
    do = server.do

    def at(days: int, hour: int = 7) -> None:
        server.now = (START + timedelta(days=days)).replace(hour=hour)

    def train(workout: dict, short: int = 0) -> dict:
        """Ticks every set as it was planned, or `short` repetitions less in the last one."""
        for exercise in workout["exercises"]:
            for number, entry in enumerate(exercise["sets"], 1):
                last = number == len(exercise["sets"])
                done = {"done": True, "weight": entry["weight"] or 50}
                if exercise["exercise"]["is_timed"]:
                    done = {"done": True, "duration_seconds": 40}
                elif entry["reps"]:
                    done["reps"] = entry["reps"] - (short if last else 0)
                do(
                    "PATCH",
                    f"/workouts/{workout['id']}/exercises/{exercise['id']}/sets/{entry['id']}",
                    done,
                )
        return do(
            "POST",
            f"/workouts/{workout['id']}/finish",
            {"energy_level": 7, "workout_intensity": 6, "challenge_level": 5},
        )

    do("PUT", "/settings",
       {"default_rest_seconds": 75, "preferred_weekdays": ["monday", "saturday"]})  # fmt: skip
    do("POST", "/exercises", {"name": "ZQ Sled Drag", "primary_muscles": ["quadriceps"],
                              "equipment": "other"})  # fmt: skip
    do("POST", "/exercises/21/aliases", {"alias_text": "ZQ sled"})
    do("POST", "/templates", {"name": "Legs", "notes": "Slowly down", "exercises": [
        {"exercise_id": 1, "target_sets": 3, "target_reps": 5, "target_weight": 200,
         "rest_seconds": 180},
        {"exercise_id": 4, "target_sets": 3, "target_reps": 8, "target_weight": 135},
        {"exercise_id": 19, "target_sets": 2, "target_duration_seconds": 40}]})  # fmt: skip
    do("POST", "/templates", {"name": "Upper body", "exercises": [
        {"exercise_id": 10, "target_sets": 3, "target_reps": 8, "target_weight": 142.5},
        {"exercise_id": 16, "target_sets": 3, "target_reps": 10, "target_weight": 95},
        {"exercise_id": 13, "target_sets": 2, "target_reps": 6}]})  # fmt: skip
    do("POST", "/templates", {"name": "Empty"})
    do(
        "POST",
        "/objectives",
        {
            "name": "Invented Peak",
            "target_date": "2028-06-17",
            "event_end_date": "2028-06-19",
            "sport": "hiking",
            "priority": 2,
        },
    )
    do(
        "POST",
        "/objectives",
        {"name": "Long walk", "target_date": "2028-05-20", "parent_objective_id": 1},
    )
    do("POST", "/objectives", {"name": "Stay strong", "kind": "open_ended"})
    do("POST", "/objectives", {"name": "Old race", "target_date": "2028-04-08"})
    do("POST", "/constraints", {"kind": "injury", "label": "Knee", "directives": "No jumps"})
    do("POST", "/constraints", {"kind": "equipment", "label": "No sled", "is_active": False})

    at(-40)
    first = do("POST", "/workouts", {"template_id": 1, "tags": ["coffee", "early"]})
    train(first)
    at(-38, 18)
    free = do("POST", "/workouts", {"name": "Free evening", "tags": ["early"]})
    pulls = do("POST", f"/workouts/{free['id']}/exercises", {"exercise_id": 13})
    path = f"/workouts/{free['id']}/exercises/{pulls['id']}/sets"
    do("POST", path, {"reps": 5, "is_warmup": True})
    do("POST", path, {"reps": 9, "rpe": 8.5, "client_uuid": SAMPLE_UUID})
    do("POST", path, {"reps": 7, "weight": 25})
    do("POST", f"/workouts/{free['id']}/finish")
    do(
        "POST",
        "/ailments",
        {"label": "Sore elbow", "onset_date": "2028-04-01", "initial_severity": 6},
    )
    do("POST", "/ailments/1/check-ins", {"check_in_date": "2028-04-05", "severity": 2})
    do("PATCH", "/ailments/1", {"status": "resolved", "notes": "Gone"})

    at(-24, 20)
    do("POST", "/coach/programs", {"spec": _plan(), "goal_text": "Get up the invented peak"})
    planned = do("GET", "/plan/calendar?start=2028-04-17&end=2028-05-31")
    planned = [e["id"] for e in planned if e["kind"] == "planned"]
    at(-23)  # Monday, all of it
    train(do("POST", f"/plan/planned/{planned[0]}/start"))
    at(-20)  # Thursday, short
    train(do("POST", f"/plan/planned/{planned[1]}/start"), short=3)
    at(-16)
    train(do("POST", f"/plan/planned/{planned[2]}/start"), short=1)
    at(-13)
    do("PATCH", f"/plan/planned/{planned[3]}", {"status": "skipped"})
    at(-9)
    do("PATCH", f"/plan/planned/{planned[4]}", {"scheduled_date": "2028-05-02",
                                                "notes": "One day later"})  # fmt: skip
    at(-8, 17)
    train(do("POST", f"/plan/planned/{planned[4]}/start"))
    # Thursday 05-04 and Monday 05-08 are missed.

    at(-12, 10)
    do("POST", "/workouts/activity", {
        "name": "Invented Ridge", "template_key": "hike", "duration_s": 14400, "regions": "legs",
        "intensity": "hard", "distance": 9.5, "elevation_gain": 3100, "terrain": "trail",
        "pack_weight": 22, "bodyweight": 170, "started_at": "2028-04-28T09:30:00Z"})  # fmt: skip
    do(
        "POST",
        "/workouts/activity",
        {
            "name": "Climbing evening",
            "template_key": "climbing",
            "regions": "upper",
            "intensity": "moderate",
            "recurrence": "weekly",
            "started_at": "2028-04-25T18:00:00Z",
        },
    )
    do("POST", "/workouts/activity", {
        "name": "Hut trip", "regions": "legs", "intensity": "hard", "sport": "hiking",
        "started_at": "2028-05-26T08:00:00Z", "event_end_date": "2028-05-28"})  # fmt: skip
    do(
        "POST",
        "/ailments",
        {"label": "Stiff ankle", "onset_date": "2028-05-06", "initial_severity": 4},
    )
    do(
        "POST",
        "/plan/planned",
        {"scheduled_date": "2028-05-13", "template_id": 2, "name": "Extra Saturday"},
    )
    at(-1, 6)
    going = do("POST", "/workouts", {"template_id": 2, "name": "Not finished"})
    entry = going["exercises"][0]
    do("PATCH", f"/workouts/{going['id']}/exercises/{entry['id']}/sets/{entry['sets'][0]['id']}",
       {"done": True, "reps": 8, "weight": 145})  # fmt: skip

    do("PUT", "/settings", {"weight_unit": "kg"}, "two")
    do("POST", "/templates", {"name": "Of user two", "exercises": [{"exercise_id": 1}]}, "two")
    do("POST", "/objectives", {"name": "Goal of two", "target_date": "2028-07-01"}, "two")
    do("POST", "/workouts", {"name": "Workout of two"}, "two")
    do("POST", "/exercises", {"name": "ZQ of two"}, "two")


def _parts() -> dict[str, list[tuple]]:
    """What each part of the app asks.

    Left out are two faults of this server, which the TypeScript version doesn't repeat: it can't
    delete a routine that a plan uses, nor a plan with a started workout.
    """
    calendar = "/plan/calendar?start=2028-04-01&end=2028-06-30"
    month = "/plan/calendar?start=2028-05-08&end=2028-05-14"
    two = "two"
    modified = _plan(
        name="Nine invented weeks",
        phases=[
            {"objective_id": 1, "name": "To the peak", "start_date": "2028-05-08",
             "duration_weeks": 5,
             "schedule": [{"routine_key": "carry", "weekday": "wednesday"},
                          {"template_id": 2, "weekday": "saturday"}],
             "progressions": [{"routine_key": "carry",
                               "weight": {"mode": "percent_of_start", "start": 1, "end": 1.2}}],
             "deload_weeks": [5]},
            {"objective_id": 3, "name": "After it", "start_date": "2028-06-20",
             "duration_weeks": 2, "schedule": [{"template_id": 1, "weekday": "tuesday"}]}],
        new_routines=[{"key": "carry", "name": "Carries", "exercises": [
            {"exercise_id": 20, "sets": 3, "reps": 10, "weight": 100, "rest_seconds": 90},
            {"exercise_id": 19, "sets": 2, "duration_seconds": 45}]}],
    )  # fmt: skip
    for flat in ("start_date", "duration_weeks", "schedule", "progressions", "deload_weeks"):
        del modified[flat]
    return {
        "who is signed in": [("GET", "/auth/me"), ("GET", "/auth/me", None, two)],
        "settings": [
            ("GET", "/settings"),
            ("GET", "/settings", None, two),
            ("PUT", "/settings", {"weight_unit": "kg", "default_sets": 4, "timer_sound": False}),
            ("PUT", "/settings", {"preferred_weekdays": []}),
            ("PUT", "/settings", {"default_sets": 0}),
            ("GET", "/settings"),
        ],
        "exercises: reading": [
            ("GET", "/exercises/1"), ("GET", "/exercises/21"), ("GET", "/exercises/22"),
            ("GET", "/exercises/999"), ("GET", "/exercises/21", None, two),
            ("GET", "/exercises/1/history"), ("GET", "/exercises/10/history?limit=1"),
            ("GET", "/exercises/13/history"), ("GET", "/exercises/1/history", None, two),
            ("GET", "/exercises/1/similar"), ("GET", "/exercises/16/similar?limit=3"),
            ("GET", "/exercises/21/similar"), ("GET", "/exercises/999/similar"),
        ],
        "exercises: saving": [
            ("POST", "/exercises", {"name": "  ZQ   Step Up ", "primary_muscles": ["quadriceps"],
                                    "secondary_muscles": ["glutes"], "equipment": "dumbbell"}),
            ("POST", "/exercises", {"name": "barbell squat"}),
            ("POST", "/exercises", {"name": "Barbell Squat", "force": True}),
            ("POST", "/exercises", {"name": "zq of two"}),
            ("POST", "/exercises", {"name": ""}),
            ("POST", "/exercises/23/aliases", {"alias_text": " step "}),
            ("POST", "/exercises/23/aliases", {"alias_text": "STEP"}),
            ("GET", "/exercises/23"),
        ],
        "routines: reading": [
            ("GET", "/templates"), ("GET", "/templates", None, two), ("GET", "/templates/1"),
            ("GET", "/templates/3"), ("GET", "/templates/4"), ("GET", "/templates/99"),
        ],
        "routines: saving": [
            ("POST", "/templates", {"name": "New", "exercises": [
                {"exercise_id": 21, "target_sets": 2, "notes": "Backwards"},
                {"exercise_id": 7, "target_reps": 12, "target_weight": 30}]}),
            ("POST", "/templates", {"name": "Wrong", "exercises": [{"exercise_id": 999}]}),
            ("POST", "/templates", {"name": ""}),
            ("PUT", "/templates/1", {"name": "Legs again"}),
            ("PUT", "/templates/1", {"exercises": [
                {"exercise_id": 2, "target_sets": 3, "target_reps": 5, "target_weight": 185},
                {"exercise_id": 18, "target_sets": 3}]}),
            ("PUT", "/templates/4", {"name": "Taken over"}),
            ("DELETE", "/templates/3"), ("DELETE", "/templates/4"),
            ("GET", "/templates"), ("GET", "/templates/1"), ("GET", calendar),
        ],
        "history": [
            ("GET", "/workouts"), ("GET", "/workouts", None, two), ("GET", "/workouts/tags"),
            *[("GET", f"/workouts/{number}") for number in range(1, 12)],
            ("GET", "/workouts/99"), ("GET", "/workouts/activity-templates"),
        ],
        "records": [
            ("GET", "/records"), ("GET", "/records?window=month"), ("GET", "/records?window=year"),
            ("GET", "/records?window=never"), ("GET", "/records", None, two),
        ],
        "goals: reading": [
            ("GET", "/objectives"), ("GET", "/objectives/active"), ("GET", "/objectives/1"),
            ("GET", "/objectives/5"), ("GET", "/objectives/active", None, two),
        ],
        "goals: saving": [
            ("POST", "/objectives", {"name": "Spring race", "target_date": "2028-05-27",
                                     "is_primary": True}),
            ("GET", "/objectives/active"),
            ("POST", "/objectives", {"name": "No date"}),
            ("POST", "/objectives", {"name": "Under a child", "target_date": "2028-05-21",
                                     "parent_objective_id": 2}),
            ("PATCH", "/objectives/1", {"is_primary": True, "priority": 5}),
            ("PATCH", "/objectives/1", {"target_date": None}),
            ("PATCH", "/objectives/1", {"event_end_date": "2028-06-01"}),
            ("PATCH", "/objectives/3", {"kind": "dated", "target_date": "2028-09-01"}),
            ("PATCH", "/objectives/2", {"parent_objective_id": None}),
            ("PATCH", "/objectives/1", {"parent_objective_id": 3}),
            ("PATCH", "/objectives/5", {"name": "Taken over"}),
            ("DELETE", "/objectives/3"), ("DELETE", "/objectives/5"),
            ("GET", "/objectives"), ("GET", "/objectives/active"), ("GET", month),
        ],
        "limits": [
            ("GET", "/constraints"), ("GET", "/constraints?active=true"),
            ("GET", "/constraints", None, two),
            ("POST", "/constraints", {"kind": "injury", "label": "Shoulder"}),
            ("POST", "/constraints", {"kind": "schedule", "label": "No Sundays"}),
            ("POST", "/constraints", {"kind": "mood", "label": "None"}),
            ("PATCH", "/constraints/1", {"is_active": False}),
            ("PATCH", "/constraints/1", {"directives": None}),
            ("PATCH", "/constraints/1", {"label": "Taken over"}, two),
            ("DELETE", "/constraints/2"), ("DELETE", "/constraints/2"), ("GET", "/constraints"),
        ],
        "injuries: reading": [
            ("GET", "/ailments"), ("GET", "/ailments?status=active"),
            ("GET", "/ailments/pending-check-ins"),
            ("GET", "/ailments/pending-check-ins?on_date=2028-05-08"),
            ("GET", "/ailments", None, two),
        ],
        "injuries: saving": [
            ("POST", "/ailments", {"label": "Tight hip"}),
            ("POST", "/ailments", {"label": "Too much", "initial_severity": 11}),
            ("POST", "/ailments/2/check-ins", {"severity": 3, "note": "Better"}),
            ("POST", "/ailments/2/check-ins", {"severity": 1}),
            ("POST", "/ailments/2/check-ins", {"severity": 1}, two),
            ("PATCH", "/ailments/2", {"status": "improving"}),
            ("PATCH", "/ailments/2", {"status": "resolved"}),
            ("PATCH", "/ailments/1", {"status": "active"}),
            ("DELETE", "/ailments/3"), ("DELETE", "/ailments/3"),
            ("GET", "/ailments"), ("GET", "/ailments/pending-check-ins"),
        ],
        "plan: reading": [
            ("GET", calendar), ("GET", month), ("GET", calendar, None, two),
            ("GET", "/plan/calendar?start=2028-05-14&end=2028-05-08"),
            ("GET", "/plan/programs"), ("GET", "/plan/programs", None, two),
            *[("GET", f"/plan/planned/{number}") for number in (1, 3, 5, 6, 8, 17)],
            ("GET", "/plan/planned/8", None, two),
            ("GET", "/coach/programs/1/changes"), ("GET", "/coach/programs/1/changes", None, two),
        ],
        "plan: saving": [
            ("POST", "/plan/planned", {"scheduled_date": "2028-05-11", "template_id": 1}),
            ("POST", "/plan/planned", {"scheduled_date": "2028-05-12", "notes": "Easy"}),
            ("POST", "/plan/planned", {"scheduled_date": "2028-05-12", "template_id": 4}),
            ("PATCH", "/plan/planned/8", {"scheduled_date": "2028-05-12", "name": "Moved"}),
            ("PATCH", "/plan/planned/8", {"exercises": [{"exercise_id": 5, "target_sets": 1}]}),
            ("PATCH", "/plan/planned/8", {"status": "lost"}),
            ("PATCH", "/plan/planned/8", {"name": "Taken over"}, two),
            ("POST", "/plan/reschedule-missed"), ("POST", "/plan/reschedule-missed"),
            ("GET", calendar),
            ("DELETE", "/plan/planned/9"), ("DELETE", "/plan/planned/9"),
            ("DELETE", "/plan/programs/1", None, two),
            ("GET", "/plan/programs"), ("GET", calendar), ("GET", "/workouts"),
        ],
        "workout: starting and sets": [
            ("POST", "/workouts/10/exercises/19/sets", {"reps": 3, "weight": 20, "done": False}),
            ("POST", "/workouts/10/exercises/19/sets",
             {"reps": 8, "client_uuid": REPLAY_UUID}),
            ("POST", "/workouts/10/exercises/19/sets",
             {"reps": 8, "client_uuid": REPLAY_UUID}),
            ("PATCH", "/workouts/10/exercises/19/sets/52", {"done": True, "reps": 7, "rpe": 9.5}),
            ("PATCH", "/workouts/10/exercises/19/sets/52", {"done": False}),
            ("PATCH", "/workouts/10/exercises/19/sets/52", {"weight": None}),
            ("PATCH", "/workouts/10/exercises/19/sets/52", {"reps": 1}, two),
            ("PATCH", "/workouts/10/exercises/18/sets/52", {"reps": 1}),
            ("DELETE", "/workouts/10/exercises/19/sets/51"),
            ("DELETE", "/workouts/10/exercises/19/sets/51"),
            ("POST", "/workouts/10/exercises/19/sets", {"duration_seconds": 30}),
            ("GET", "/workouts/10"),
            ("POST", "/workouts", {"template_id": 1, "tags": ["late"]}),
            ("POST", "/workouts", {"template_id": 4}), ("POST", "/workouts", {}),
            ("GET", "/workouts/13"),
        ],
        "workout: exercises": [
            ("POST", "/workouts/10/exercises", {"exercise_id": 18, "target_sets": 2,
                                                "target_reps": 12}),
            ("POST", "/workouts/10/exercises", {"exercise_id": 999}),
            ("PATCH", "/workouts/10/exercises/18", {"rest_seconds": 45, "notes": "Slow"}),
            ("PATCH", "/workouts/10/exercises/reorder", {"exercise_ids": [19, 17, 20, 18]}),
            ("PATCH", "/workouts/10/exercises/reorder", {"exercise_ids": [19, 17]}),
            ("GET", "/workouts/10"),
            ("POST", "/workouts/10/exercises/18/replace", {"exercise_id": 17}),
            ("POST", "/workouts/10/exercises/18/replace", {"exercise_id": 19}),
            ("DELETE", "/workouts/10/exercises/19"), ("DELETE", "/workouts/10/exercises/19"),
            ("DELETE", "/workouts/10/exercises/17", None, two),
            ("GET", "/workouts/10"),
        ],
        "workout: finishing": [
            ("PATCH", "/workouts/10", {"name": "Finished late", "tags": ["late", "early"]}),
            ("PATCH", "/workouts/10", {"energy_level": 11}),
            ("POST", "/workouts/10/finish", {"energy_level": 3}),
            ("POST", "/workouts/10/finish"),
            ("POST", "/plan/planned/7/start"), ("POST", "/plan/planned/7/start"),
            *[("PATCH", f"/workouts/12/exercises/20/sets/{number}", {"done": True})
              for number in (52, 53, 54)],
            ("PATCH", "/workouts/12/exercises/21/sets/55", {"done": True}),
            ("POST", "/workouts/12/finish", {"workout_intensity": 9}),
            ("GET", calendar), ("GET", "/coach/programs/1/changes"),
            ("DELETE", "/workouts/12"), ("DELETE", "/workouts/3"), ("DELETE", "/workouts/2"),
            ("DELETE", "/workouts/2"), ("DELETE", "/workouts/1", None, two),
            ("GET", "/plan/planned/7"), ("GET", "/plan/planned/1"), ("GET", "/workouts"),
        ],
        "activities": [
            ("POST", "/workouts/activity", {"name": "Swim", "template_key": "swimming",
                                            "duration_s": 2400, "intensity": "light"}),
            ("POST", "/workouts/activity", {
                "name": "Loaded walk", "template_key": "walk", "duration_s": 3600, "distance": 3,
                "elevation_gain": 500, "terrain": "road", "pack_weight": 30, "bodyweight": 170}),
            ("POST", "/workouts/activity", {"name": "No weight", "pack_weight": 30}),
            ("POST", "/workouts/activity", {"name": "Race", "started_at": "2028-06-03T08:00:00Z",
                                            "objective_id": 1}),
            ("POST", "/workouts/activity", {"name": "Goal of two", "objective_id": 5}),
            ("POST", "/workouts/activity", {"name": "Backwards", "event_end_date": "2028-05-01"}),
            ("POST", "/workouts/activity", {"name": "Walk", "distance": 5, "elevation_gain": 100,
                                            "pack_weight": 12, "bodyweight": 80,
                                            "duration_s": 3600}, two),
            ("PATCH", "/workouts/9", {"distance": 10, "intensity": "moderate", "notes": "Windy"}),
            ("PATCH", "/workouts/9", {"ended_at": "2028-05-28T15:00:00Z"}),
            ("PATCH", "/workouts/7", {"pack_weight": 25, "elevation_gain": 3000}),
            ("PATCH", "/workouts/10", {"distance": 10}),
            ("POST", "/workouts/8/occurrences", {"occurrence_date": "2028-05-16"}),
            ("POST", "/workouts/8/occurrences", {"occurrence_date": "2028-05-16"}),
            ("POST", "/workouts/8/occurrences", {"occurrence_date": "2028-05-17"}),
            ("POST", "/workouts/9/occurrences", {"occurrence_date": "2028-05-26"}),
            ("GET", calendar),
            ("PATCH", "/workouts/8", {"recurrence": "none"}),
            ("DELETE", "/workouts/7"),
            ("GET", calendar), ("GET", "/workouts"),
        ],
        "coach: a new plan": [
            ("POST", "/coach/generate", {"message": "Eight weeks, two days"}, "one", _plan(
                start_date="2028-05-15")),
            ("POST", "/coach/programs", {"spec": _plan(start_date="2028-05-15"), "name": " Mine "}),
            ("POST", "/coach/programs", {"spec": _plan(schedule=[
                {"template_id": 4, "weekday": "monday"}], progressions=[])}),
            ("GET", "/plan/programs"), ("GET", calendar),
            ("DELETE", "/plan/programs/2"), ("GET", "/plan/programs"),
        ],
        "coach: a changed plan": [
            ("POST", "/coach/programs/1/modify", {"message": "Add carries"}, "one", modified),
            ("PUT", "/coach/programs/1", {"spec": modified, "name": "Changed"}),
            ("PUT", "/coach/programs/1", {"spec": modified}, two),
            ("GET", "/coach/programs/1/changes"), ("GET", "/templates"), ("GET", calendar),
        ],
    }  # fmt: skip


def make_requests(sample: str) -> list[dict]:
    parts = []
    for part, requests in _parts().items():
        with serving(sample) as (server, db):
            before = {table: _rows(db, table) for table in _tables(db)}
            asked = []
            for method, path, *rest in requests:
                body, user, model = [*rest, None, None, None][:3]
                if model:
                    server.model.append(model)
                answer = server.ask(method, path, body, user or "one")
                assert answer.status_code < 500, (part, method, path)
                case = {"method": method, "path": path, "status": answer.status_code}
                if body is not None:
                    case["body"] = body
                if user:
                    case["user"] = user
                if model:
                    case["model"] = model
                # A refused body is told in other words, so only that it is refused counts.
                if answer.content and answer.status_code != 422:
                    case["answer"] = answer.json(object_hook=_recorded)
                asked.append(case)
                server.now += timedelta(minutes=1)
            after = {table: _rows(db, table) for table in _tables(db)}
            saved = {t: rows for t, rows in after.items() if rows != before[t]}
            parts.append({"part": part, "requests": asked, "saved": saved})
    return parts
