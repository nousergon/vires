# Architecture

Vires is moving from a Python server to one in TypeScript. Until the switch, both are in this repository and in every release. They read the same settings and the same SQLite file, and answer at the same addresses. The screens don't know which one answers.

| Folder          | What it owns                                                                     |
| --------------- | -------------------------------------------------------------------------------- |
| `shared`        | The shape of what the server and the screens send each other, described once with Zod |
| `server`        | The start, sign-in, the database and the log                                     |
| `server/routes` | One file per part of the app: its addresses and its SQL. `app.ts` has a line for each |
| `server/core`   | Calculations: a plan to workouts, the next weight, moving a missed day. It arrives with the first one |
| `web`           | The screens                                                                      |
| `test`          | The tests of `server` and `shared`. `sample.ts` has the invented database and a signed-in user |
| `test/answers`  | Invented input with what the Python version makes of it, and its tables          |
| `scripts`       | `check.ts` is what `npm run check` runs                                          |
| `api`, `alembic`, `tests` | The Python version. It gets repairs only, and goes after the switch    |

## Working on the TypeScript version

- `npm ci --ignore-scripts`, then `npm run check` before every push. It needs Node 24.
- A calculation in `server/core` reads no database, no file and no clock. It gets everything from its caller, today's date too.
- Describe a shape once, in `shared`, and take the type from it with `z.infer`. A row from the database goes through `row` or `rows` in `server/db.ts`, with `column` for flags, times and JSON.
- Every query names the user: `WHERE user_id = ?` with `c.var.user`. A change of several rows is one `transaction`.
- An answer has the same fields and values as the Python version's. An error is `{ "detail": "…" }`: throw `HTTPException`, and let a `ZodError` through.
- The Python version must be able to read whatever this one saves. Until the switch, only Alembic changes a table, and only by adding.
- Python rounds a half to the even number (`round(2.5)` is 2). `Math.round` doesn't.
- When a repair of the Python version changes an answer, `uv run python -m scripts.make_answers` writes `test/answers` anew.
- Log a key step once, with `log`. Never log what someone typed, a secret, or an outside service's own error text.
- Keep a test only if it is the one that would catch a failure, and name it for that failure.
- Use a package only when Node's own library can't do the job.
- This repository is public: no names of servers, accounts or private repositories. Everything in tests is invented, with dates from 2028.
