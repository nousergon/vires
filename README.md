# Vires

> *vires acquirit eundo* — "it gathers strength as it goes."

[![CI](https://github.com/nousergon/vires/actions/workflows/ci.yml/badge.svg)](https://github.com/nousergon/vires/actions/workflows/ci.yml)
[![backend coverage](https://raw.githubusercontent.com/nousergon/vires/badges/coverage-backend.svg)](https://github.com/nousergon/vires/actions/workflows/ci.yml)
[![frontend coverage](https://raw.githubusercontent.com/nousergon/vires/badges/coverage-frontend.svg)](https://github.com/nousergon/vires/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/nousergon/vires)](LICENSE)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![React](https://img.shields.io/badge/React-149ECA?logo=react&logoColor=white)](https://react.dev/)
[![PWA](https://img.shields.io/badge/PWA-installable-5A0FC8?logo=pwa&logoColor=white)](https://web.dev/progressive-web-apps/)

A strength-training tracker. Log workouts, build reusable routines, and find
exercises with **hybrid keyword + semantic search**. Mobile-first PWA — installable
to your phone's home screen, works like a native app.

This is the **tracking + exercise-library substrate** for a larger strength-coach
vision; the AI coach (multi-week program generation) is intentionally out of scope
for this MVP, but the data model is built to receive it.

## Features

- **Log workouts** — start empty or from a routine; sets × reps × weight, warm-up
  flags, per-set ✓ with an inline **rest countdown**, and a **hold timer** for
  isometric moves (planks, stretches).
- **Routines** — reusable templates with target sets/reps/weight/rest per exercise;
  starting a workout pre-fills the set rows (and "last time" carries forward).
- **Hybrid exercise search** — type `RDL` or describe a movement
  ("the hamstring curl where your feet are held down") and find it. The same
  embedding index detects near-duplicates when you add a custom exercise.
- **Offline-friendly PWA** with a chosen weight unit, configurable defaults, and
  full workout history.

## Stack

- **Backend:** FastAPI + SQLAlchemy (SQLite in dev → Postgres for multi-tenant).
- **Search:** local hybrid retrieval — SQLite FTS5 (BM25) ∥ FastEmbed
  (`bge-small-en-v1.5`, 384-d) cosine, fused with Reciprocal Rank Fusion. No API
  keys, no GPU. Same embedding index powers near-duplicate exercise detection.
- **Frontend:** React (Vite) + TypeScript + Tailwind, shipped as an installable PWA.

## Local development

Requires [uv](https://docs.astral.sh/uv/) and Node 24. The server is moving from Python to TypeScript;
[ARCHITECTURE.md](ARCHITECTURE.md) says what is where.

```bash
# Backend (Python 3.13)
uv sync
uv run alembic upgrade head        # create the schema
uv run python -m api.db.seed       # seed the exercise catalog
uv run uvicorn api.main:app --reload   # http://127.0.0.1:8000

# Frontend
npm ci --ignore-scripts
npm run dev                        # http://127.0.0.1:5173

# The new server, on the same database (instead of uvicorn, or beside it with VIRES_PORT)
VIRES_DEV_AUTH_BYPASS=true npm run dev:server
```

Run tests + lint (the coach tests need [`gitleaks`](https://github.com/gitleaks/gitleaks) on the `PATH`):

```bash
uv run pytest
uv run ruff check .
npm run check                      # the screens and the new server
```

## Install a release

Every green main commit is an immutable GitHub release: `vires-host.lock` holds the app, with its
built PWA and migrations, and every dependency, each with its hash. A host needs Python 3.12 and,
for the coach, `gitleaks`; no checkout and no Node.js. In a new virtual environment:

```bash
pip install --no-deps --require-hashes -r vires-host.lock
package=$(python -c 'import api, os; print(os.path.dirname(api.__file__))')
export VIRES_WEB_DIST_DIR=$package/web VIRES_DATABASE_URL=sqlite:////var/lib/vires/vires.db
alembic -c "$package/migrations/alembic.ini" upgrade head
python -m api.db.seed
python -m api.services.search      # the search index; downloads the embedding model once
uvicorn api.main:app --port 8530   # http://127.0.0.1:8530/app/
```

All settings are in [`api/config.py`](api/config.py). Set the paths of the search index and the
coach logs too, or they are written to the current folder.

## License

AGPL-3.0-only. See [LICENSE](LICENSE), [NOTICE](NOTICE), and
[CONTRIBUTING.md](CONTRIBUTING.md).
