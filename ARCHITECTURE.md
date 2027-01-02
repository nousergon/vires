# Architecture

Vires is moving from a Python server to one in TypeScript. Until the switch, both are in this repository and in every release. They read the same settings and the same SQLite file, and answer at the same addresses. The screens don't know which one answers.

| Folder          | What it owns                                                                     |
| --------------- | -------------------------------------------------------------------------------- |
| `shared`        | The shape of what the server and the screens send each other, described once with Zod |
| `server`        | The start, sign-in, the database and the log                                     |
| `server/routes` | One file per part of the app: its addresses and its SQL. `app.ts` has a line for each |
| `server/core`   | Calculations: a plan to workouts, the next weight, moving a missed day. It arrives with the first one |
| `server/compare.ts` | Asks both servers for everything they show, on copies of one database, and says where they differ. It goes with the Python version at the switch |
| `web`           | The screens                                                                      |
| `test`          | The tests of `server` and `shared`. `sample.ts` has the invented database and a signed-in user |
| `test/answers`  | What the Python version answers. `sample.sql` is an invented database, `requests.json` has requests to it with their answers and what they save, the others have cases for one calculation each. A TypeScript test uses a file as soon as its part is built |
| `scripts`       | `check.ts` is what `npm run check` runs                                          |
| `api`, `alembic`, `tests` | The Python version. It gets repairs only, and goes after the switch    |

## Coach traces

The TypeScript coach records a request only when `VIRES_TRACES_PATH` names an absolute folder. Create a private folder outside the web tree. Chats contain training context, prompts and answers even after the router key and long token-like strings are masked.

When `ask` finishes, Node writes a temporary gzip file and renames it to `trace-<trace id>.jsonl.gz`. Each line holds one OTLP JSON span. The `invoke_agent` root records the kind and result. Each router attempt, including retries and corrections, adds a `chat` with OpenTelemetry GenAI attributes. The W3C `traceparent` header carries the trace and root ids so the router log can be matched to the file. A write failure logs `trace unwritten` with the trace id and leaves the coach's answer unchanged.

## The nightly comparison

Run `node compare.mjs vires.db /path/to/uvicorn NAME`. The caller keeps the last line of standard output, a JSON record checked with Zod. NAME identifies the check. The program takes no output path.

Exit 0 means the record was printed. Only `ok` means the answers agree. `attention` lists the places that differ, with counts and example addresses, or a single `compare` finding if the comparison could not finish. In that case there are no table counts and unknown measurements are null. The day is local to the start of the run. The live release and time are Python's. An interrupted run exits 1 without a record.

## Working on the TypeScript version

- `npm ci --ignore-scripts`, then `npm run check` before every push. It needs Node 24.
- A calculation in `server/core` reads no database, no file and no clock. It gets everything from its caller, today's date too.
- A part of the app gets what it needs from outside from `app.ts` (`Outside`): the database, and later the clock. It never asks for the time itself.
- Prepare every SQL statement once, when a part is made, as `row` does. A server whose database lacks a table or column then doesn't start.
- When a part of `requests.json` works, add its name to `BUILT` in `test/same.test.ts`. That test sends its requests and compares every answer and every saved row, so such a part needs few tests of its own.
- Describe a shape once, in `shared`, and take the type from it with `z.infer`. A row from the database is checked in `server/db.ts`, and `column` there says how to read what SQLite has no type for.
- Every query names the user: `WHERE user_id = ?` with `c.var.user`. A change of several rows is one transaction.
- An answer has the same fields and values as the Python version's. An error is `{ "detail": "…" }`: throw `HTTPException`, and let a `ZodError` through.
- The Python version must be able to read whatever this one saves. Until the switch, only Alembic changes a table, and only by adding.
- Python rounds a half to the even number (`round(2.5)` is 2). `Math.round` doesn't.
- When a repair of the Python version changes an answer, `uv run python -m scripts.make_answers` writes `test/answers` anew.
- Log a key step once, with `log`. Never log what someone typed, a secret, or an outside service's own error text.
- Keep a test only if it is the one that would catch a failure, and name it for that failure.
- Use a package only when Node's own library can't do the job.
- This repository is public: no names of servers, accounts or private repositories. Everything in tests is invented, with dates from 2028.
