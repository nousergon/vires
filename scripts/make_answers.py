"""Writes `test/answers`: invented input with what this Python code makes of it.

The TypeScript version has to give the same answers. `tests/test_answers.py` fails when a repair of
this code changes one; run `uv run python -m scripts.make_answers` then. For each part that the
TypeScript version has already, its tests then say what to repair there. Goes together with the
Python code.
"""

from __future__ import annotations

import json
import os
import random
import re
import sqlite3
import subprocess
import sys
import tempfile
from dataclasses import asdict
from datetime import date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

from api.schemas.coach import ProgramSpec
from api.services import reschedule
from api.services.coach import autoregulate as weights
from api.services.coach import materialize as plan
from scripts.make_requests import START, make_requests, make_sample

ROOT = Path(__file__).resolve().parent.parent
FOLDER = ROOT / "test" / "answers"

EXERCISES = [
    {"exercise_id": 1, "name": "Invented Squat", "is_timed": False},
    {"exercise_id": 2, "name": "Invented Press", "is_timed": False},
    {"exercise_id": 3, "name": "Invented Hold", "is_timed": True},
    {"exercise_id": 4, "name": "Invented Row", "is_timed": False},
]


def _routine(number: int, name: str, *exercises: dict) -> dict:
    known = {e["exercise_id"]: e for e in EXERCISES}
    empty = dict.fromkeys(
        ("target_sets", "target_reps", "target_weight", "target_duration_seconds",
         "rest_seconds", "last_weight")
    )  # fmt: skip
    return {
        "template_id": number,
        "name": name,
        "exercises": [{**known[e["exercise_id"]], **empty, **e} for e in exercises],
    }


ROUTINES = [
    _routine(
        11,
        "Legs",
        {"exercise_id": 1, "target_sets": 3, "target_reps": 8, "target_weight": 137.5},
        {"exercise_id": 3, "target_sets": 2, "target_duration_seconds": 45, "rest_seconds": 60},
        {"exercise_id": 4, "target_sets": 3, "target_reps": 10, "last_weight": 61},
    ),
    _routine(
        12,
        "Upper body",
        {"exercise_id": 2, "target_sets": 4, "target_reps": 5, "rest_seconds": 120},
        {"exercise_id": 4, "target_sets": 3, "target_reps": 12, "target_weight": 40},
    ),
]


def _curve(mode: str, start: float, end: float, steps: int | None = None) -> dict:
    return {"mode": mode, "start": start, "end": end, "steps": steps}


def _flat(**fields: object) -> dict:
    return {
        "name": "Invented plan",
        "start_date": "2028-03-01",
        "duration_weeks": 4,
        "schedule": [{"template_id": 11, "weekday": "monday"}],
        **fields,
    }


def _plans() -> dict[str, dict]:
    both = [{"template_id": 11, "weekday": "tuesday"}, {"template_id": 12, "weekday": "friday"}]
    named = {
        "a routine kept as it is": _flat(),
        "one week only": _flat(
            duration_weeks=1,
            progressions=[{"template_id": 11, "reps": _curve("linear", 8, 3)}],
        ),
        "the start day is the training day": _flat(
            schedule=[{"template_id": 11, "weekday": "wednesday"}]
        ),
        "older plans hold the weekday as a number or a short name": _flat(
            schedule=[{"template_id": 11, "weekday": 0}, {"template_id": 12, "weekday": "Thu"}]
        ),
        "a routine that no longer exists is left out": _flat(
            schedule=[{"template_id": 11, "weekday": "monday"},
                      {"template_id": 99, "weekday": "friday"}]
        ),
        "a half step rounds to the even one": _flat(
            duration_weeks=5,
            progressions=[
                {"template_id": 11, "exercise_id": 1, "weight": _curve("linear", 136.25, 146.25)},
                {"template_id": 11, "exercise_id": 4, "weight": _curve("linear", 61.25, 63.75)},
            ],
        ),
        "half a repetition rounds to the even one": _flat(
            duration_weeks=5,
            progressions=[{"template_id": 11, "reps": _curve("linear", 10, 8)}],
        ),
        "a share of the starting weight": _flat(
            duration_weeks=6,
            progressions=[{"template_id": 11, "weight": _curve("percent_of_start", 1.0, 1.3)}],
        ),
        "a share of a weight that nobody knows": _flat(
            schedule=[{"template_id": 12, "weekday": "monday"}],
            progressions=[{"template_id": 12, "weight": _curve("percent_of_start", 1.0, 1.3)}],
        ),
        "a given starting weight comes first": _flat(
            progressions=[
                {"template_id": 11, "seed_weight": 101, "weight": _curve("percent_of_start", 1, 2)}
            ],
        ),
        "steps": _flat(
            duration_weeks=8,
            progressions=[
                {"template_id": 11, "exercise_id": 1, "weight": _curve("step", 100, 130, 4)},
                {"template_id": 11, "exercise_id": 4, "weight": _curve("step", 50, 60),
                 "reps": _curve("constant", 9, 5)},
            ],
        ),
        "a rule for one exercise beats the routine's": _flat(
            progressions=[
                {"template_id": 11, "exercise_id": 1, "sets": 5},
                {"template_id": 11, "sets": 2, "reps": _curve("linear", 12, 6)},
            ],
        ),
        "easier weeks": _flat(
            schedule=both,
            duration_weeks=6,
            deload_weeks=[3, 6],
            progressions=[{"template_id": 11, "weight": _curve("linear", 100, 125)}],
        ),
        "new routines, two on one day": _flat(
            new_routines=[
                {"key": "carry", "name": "Carries", "exercises": [
                    {"exercise_id": 1, "sets": 3, "reps": 6, "weight": 83},
                    {"exercise_id": 3, "sets": 3, "duration_seconds": 30, "rest_seconds": 45}]},
                {"key": "pull", "name": "Pull", "exercises": [
                    {"exercise_id": 4, "sets": 4, "reps": 8}]},
            ],
            schedule=[{"routine_key": "carry", "weekday": "monday"},
                      {"routine_key": "pull", "weekday": "monday"},
                      {"template_id": 12, "weekday": "monday"}],
            progressions=[
                {"routine_key": "carry", "weight": _curve("percent_of_start", 1, 1.2)},
                {"routine_key": "pull", "seed_weight": 70},
            ],
        ),
        "two goals, one after the other": {
            "name": "Invented season",
            "phases": [
                {"objective_id": 5, "name": "Second", "start_date": "2028-04-12",
                 "duration_weeks": 3, "schedule": both,
                 "progressions": [{"template_id": 11, "weight": _curve("linear", 140, 150)}],
                 "deload_weeks": [3]},
                {"objective_id": 4, "name": "First", "start_date": "2028-03-06",
                 "duration_weeks": 5, "schedule": both},
            ],
        },
    }  # fmt: skip
    chance = random.Random(1)
    for number in range(1, 25):
        weeks = chance.randint(1, 9)
        named[f"by chance {number}"] = _flat(
            start_date=str(date(2028, 1, 1) + timedelta(days=chance.randint(0, 365))),
            duration_weeks=weeks,
            schedule=[
                {"template_id": 11, "weekday": chance.choice(["monday", "sunday", "thursday"])}
            ],
            deload_weeks=[w for w in range(1, weeks + 1) if chance.random() < 0.2],
            progressions=[
                {
                    "template_id": 11,
                    "exercise_id": exercise,
                    "sets": chance.choice([None, 4]),
                    "reps": _curve("linear", chance.randint(5, 12), chance.randint(1, 12)),
                    "weight": chance.choice([
                        _curve("linear", chance.randint(80, 600) / 4, chance.randint(80, 600) / 4),
                        _curve("percent_of_start", 1, chance.randint(100, 150) / 100),
                        _curve("step", chance.randint(40, 200), chance.randint(40, 200),
                               chance.choice([None, 1, 3, 5])),
                    ]),
                }
                for exercise in (1, 4)
            ],
        )  # fmt: skip
    return named


def plan_answers() -> dict:
    answers = []
    for name, saved in _plans().items():
        for unit in ("lb", "kg"):
            context = plan.MaterializeContext(
                templates={
                    r["template_id"]: plan.TemplateCtx(
                        r["template_id"],
                        r["name"],
                        [plan.TemplateExerciseCtx(**e) for e in r["exercises"]],
                    )
                    for r in ROUTINES
                },
                weight_unit=unit,
            )
            meta = {e["exercise_id"]: (e["name"], e["is_timed"]) for e in EXERCISES}
            spec = ProgramSpec.model_validate(saved)
            spec, context = plan.synthesize_routines(spec, context, meta)
            workouts = [asdict(w) for w in plan.materialize(spec, context)]
            answers.append(
                {
                    "name": f"{name}, {unit}",
                    "plan": saved,
                    "weight_unit": unit,
                    "answer": {
                        "start_date": plan.start_date_of(spec),
                        "end_date": plan.end_date(spec),
                        "workouts": workouts,
                    },
                }
            )
    return {"routines": ROUTINES, "exercises": EXERCISES, "cases": answers}


def weight_answers() -> dict:
    def lifted(reps: int | None, weight: float | None, completed: bool = True) -> dict:
        return {
            "reps": reps, "weight": weight, "duration_seconds": None, "completed": completed
        }  # fmt: skip

    def held(seconds: int | None, completed: bool = True) -> dict:
        return {
            "reps": None, "weight": None, "duration_seconds": seconds, "completed": completed
        }  # fmt: skip

    target = {"is_timed": False, "target_sets": 3, "target_reps": 8, "target_weight": 100,
              "target_duration_seconds": None}  # fmt: skip
    hold = {"is_timed": True, "target_sets": 2, "target_reps": None, "target_weight": None,
            "target_duration_seconds": 40}  # fmt: skip
    cases = {
        "all done": (target, [lifted(8, 100)] * 3),
        "more than asked": (target, [lifted(10, 105)] * 4),
        "one repetition short": (target, [lifted(8, 100), lifted(8, 100), lifted(7, 100)]),
        "two repetitions short": (target, [lifted(8, 100), lifted(8, 100), lifted(6, 100)]),
        "a set is missing": (target, [lifted(8, 100)] * 2),
        "a set isn't ticked": (target, [lifted(8, 100)] * 2 + [lifted(8, 100, False)]),
        "less weight, all repetitions": (target, [lifted(8, 95)] * 3),
        "less weight, few repetitions": (target, [lifted(4, 95)] * 3),
        "less weight and a set missing": (target, [lifted(8, 95)] * 2),
        "nothing done": (target, []),
        "nothing ticked": (target, [lifted(8, 100, False)] * 3),
        "no weight written": (target, [lifted(8, None)] * 3),
        "one weight not written": (target, [lifted(8, 100), lifted(8, None), lifted(8, 100)]),
        "no target weight": ({**target, "target_weight": None}, [lifted(8, 100)] * 3),
        "no target repetitions": ({**target, "target_reps": None}, [lifted(8, 100)] * 3),
        "no target sets": ({**target, "target_sets": None}, [lifted(8, 100)]),
        "hold done": (hold, [held(40), held(45)]),
        "hold too short": (hold, [held(40), held(30)]),
        "a hold is missing": (hold, [held(60)]),
        "no hold time written": (hold, [held(None), held(None)]),
        "no target hold": ({**hold, "target_duration_seconds": None}, [held(40), held(40)]),
    }
    planned = [
        {"target_weight": 100.0, "target_duration_seconds": None},
        {"target_weight": 101.2, "target_duration_seconds": None},
        {"target_weight": 2.5, "target_duration_seconds": None},
        {"target_weight": None, "target_duration_seconds": 40},
        {"target_weight": None, "target_duration_seconds": 5},
        {"target_weight": None, "target_duration_seconds": None},
    ]
    answers = []
    for name, (wanted, sets) in cases.items():
        for unit in ("lb", "kg"):
            done = weights.ExercisePerformance(
                exercise_id=1, sets=[weights.SetResult(**s) for s in sets], **wanted
            )
            found = weights.assess_exercise(done, unit)
            after = [SimpleNamespace(**p) for p in planned]
            changed = [weights._apply(p, found, unit) for p in after]
            answers.append(
                {
                    "name": f"{name}, {unit}",
                    "weight_unit": unit,
                    "done": {**wanted, "sets": sets},
                    "answer": {
                        "verdict": found.verdict,
                        "weight_delta": found.weight_delta,
                        "duration_delta_seconds": found.duration_delta_seconds,
                        "planned_after": [
                            {**vars(p), "changed": c} for p, c in zip(after, changed, strict=True)
                        ],
                    },
                }
            )
    return {"planned_before": planned, "lookahead": weights.AUTOREG_LOOKAHEAD, "cases": answers}


def move_answers() -> dict:
    today = date(2028, 5, 10)

    def day(offset: int) -> str:
        return str(today + timedelta(days=offset))

    def missed(number: int, offset: int, end: int | None = None) -> dict:
        return {"id": number, "scheduled_date": day(offset),
                "program_end": None if end is None else day(end)}  # fmt: skip

    def activity(offset: int, end: int | None = None, recurrence: str = "none",
                 intensity: str = "hard") -> dict:  # fmt: skip
        return {"date": day(offset), "end_date": None if end is None else day(end),
                "recurrence": recurrence, "intensity": intensity}  # fmt: skip

    cases: dict[str, tuple[list[dict], list[int], list[dict]]] = {
        "an empty calendar": ([missed(1, -1)], [], []),
        "today is taken": ([missed(1, -1)], [0], []),
        "not on the day before a workout": ([missed(1, -1)], [1], []),
        "the day before a workout when nothing else is left": ([missed(1, -1, 2)], [1, 3], []),
        "the longest overdue goes first": ([missed(1, -1), missed(2, -3), missed(3, -3)], [], []),
        "not beside a hard day": ([missed(1, -1)], [], [activity(1)]),
        "a hard trip of several days": ([missed(1, -1)], [], [activity(-1, 2)]),
        "a hard day every week": ([missed(1, -1)], [2, 4], [activity(-20, None, "weekly")]),
        "an easy day is no reason": ([missed(1, -1)], [], [activity(0, None, "none", "light")]),
        "a hard day just past the end": ([missed(1, -1, 1)], [0], [activity(2)]),
        "no day left": ([missed(1, -1, 1)], [0, 1], []),
        "the plan has ended": ([missed(1, -5, -2)], [], []),
        "nothing missed": ([], [1], []),
    }
    chance = random.Random(2)
    for number in range(1, 41):
        cases[f"by chance {number}"] = (
            [
                missed(n, -chance.randint(1, 9), chance.choice([None, 3, 8, 20]))
                for n in range(1, chance.randint(2, 6))
            ],
            sorted(chance.sample(range(0, 21), chance.randint(0, 9))),
            [
                activity(
                    chance.randint(-12, 15),
                    None,
                    chance.choice(["none", "weekly"]),
                    chance.choice(["hard", "hard", "moderate"]),
                )
                for _ in range(chance.randint(0, 2))
            ],
        )

    answers = []
    for name, (workouts, occupied, activities) in cases.items():
        found = [
            SimpleNamespace(
                id=w["id"],
                scheduled_date=date.fromisoformat(w["scheduled_date"]),
                program_id=1 if w["program_end"] else None,
                program=SimpleNamespace(end_date=date.fromisoformat(w["program_end"]))
                if w["program_end"]
                else None,
            )
            for w in workouts
        ]
        last = max(
            [w.program.end_date for w in found if w.program]
            + [today + timedelta(days=reschedule.DEFAULT_HORIZON_DAYS)]
        )
        blocked = reschedule._hard_blocked_dates(
            [
                (
                    SimpleNamespace(started_at=datetime.fromisoformat(a["date"])),
                    SimpleNamespace(
                        intensity=a["intensity"],
                        recurrence=a["recurrence"],
                        event_end_date=a["end_date"] and date.fromisoformat(a["end_date"]),
                    ),
                )
                for a in activities
            ],
            today - timedelta(days=1),
            last + timedelta(days=1),
        )
        taken = {today + timedelta(days=o) for o in occupied}
        moves = reschedule.plan_reschedule_moves(found, taken, blocked, today)
        answers.append(
            {
                "name": name,
                "missed": workouts,
                "taken": [day(o) for o in occupied],
                "activities": activities,
                "answer": [{"id": w.id, "to": to} for w, to in moves],
            }
        )
    return {"today": today, "cases": answers}


def _steady(sql: str) -> str:
    """One line, with a table's constraints in order: a migration that copies a table mixes them."""
    parts = [" ".join(part.split()) for part in re.split(r",\s*\n", sql.removesuffix("\n)"))]
    rules = [p for p in parts if re.match("(CONSTRAINT|FOREIGN|PRIMARY|UNIQUE) ", p)]
    if not rules:
        return " ".join(sql.split())
    return ", ".join([p for p in parts if p not in rules] + sorted(rules)) + ")"


def tables() -> str:
    """The database as the migrations make it, without what SQLite adds by itself."""
    with tempfile.TemporaryDirectory() as folder:
        file = Path(folder) / "vires.db"
        subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"],
            cwd=ROOT,
            env={**os.environ, "VIRES_DATABASE_URL": f"sqlite:///{file}"},
            check=True,
            capture_output=True,
        )
        db = sqlite3.connect(file)
        found = db.execute(
            "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE "
            "'exercises\\_fts\\_%' ESCAPE '\\' ORDER BY type DESC, name"
        ).fetchall()
        version = db.execute("SELECT version_num FROM alembic_version").fetchone()[0]
        db.close()
    lines = [_steady(sql) + ";\n" for (sql,) in found]
    return "".join(lines) + f"INSERT INTO alembic_version VALUES ('{version}');\n"


def answers() -> dict[str, str]:
    """What each file holds: one case per line, so that a change shows which."""
    sample = make_sample(tables())
    requests = ",\n".join(
        json.dumps({"part": p["part"]})[:-1]
        + ', "requests": [\n'
        + ",\n".join(json.dumps(r) for r in p["requests"])
        + '\n], "saved": '
        + json.dumps(p["saved"])
        + "}"
        for p in make_requests(sample)
    )
    files = {
        "sample.sql": sample,
        "requests.json": f'{{"start": "{START.isoformat()}", "parts": [\n{requests}\n]}}\n',
    }
    for name, make in (
        ("plan.json", plan_answers),
        ("weights.json", weight_answers),
        ("moves.json", move_answers),
    ):
        content = make()
        cases = ",\n".join(json.dumps(c, default=str) for c in content.pop("cases"))
        rest = json.dumps(content, default=str)[:-1]
        files[name] = f'{rest}, "cases": [\n{cases}\n]}}\n'
    return files


if __name__ == "__main__":
    FOLDER.mkdir(parents=True, exist_ok=True)
    for name, text in answers().items():
        (FOLDER / name).write_text(text)
