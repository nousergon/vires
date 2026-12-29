import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import type { Database } from '../server/db.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

/** The parts of `requests.json` that this version answers. A change that builds one adds its name. */
const BUILT = ['who is signed in'];

const Row = z.record(z.string(), z.unknown());
const Requests = z.object({
  start: z.coerce.date(),
  parts: z.array(
    z.object({
      part: z.string(),
      requests: z.array(
        z.object({
          method: z.string(),
          path: z.string(),
          body: z.unknown().optional(),
          user: z.string().default('one'),
          status: z.number(),
          answer: z.unknown().optional(),
        }),
      ),
      saved: z.record(z.string(), z.array(Row)),
    }),
  ),
});

const { start, parts } = Requests.parse(JSON.parse(readFileSync('test/answers/requests.json', 'utf8')));

for (const name of BUILT) {
  test(`the app or the Python version finds something else than before: ${name}`, async () => {
    const part = parts.find(({ part }) => part === name);
    assert.ok(part, `requests.json has no part ${name}`);
    const db = sampleDatabase();
    const before = tables(db);
    let now = start;
    const ask = sampleApp({ db, now: () => now });
    for (const { method, path, body, user, status, answer } of part.requests) {
      const where = `${method} ${path} of ${user} at ${now.toISOString()}`;
      const got = await ask(`/app/api${path}`, { method, user, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await got.text();
      assert.equal(got.status, status, `${where}: ${text}`);
      // A refused body has no `answer`: this version may say why in other words.
      if (answer !== undefined) assert.deepEqual(JSON.parse(text), answer, where);
      now = new Date(now.getTime() + 60_000);
    }
    // `saved` has the tables that the Python version changed. Every other one must be as it was.
    const after = tables(db);
    for (const table of Object.keys(after))
      assert.deepEqual(after[table], part.saved[table] ?? before[table], `the table ${table}`);
  });
}

/** Every table with its rows. The search index makes tables of its own, which only it understands. */
function tables(db: Database): Record<string, Record<string, unknown>[]> {
  const names = db
    .prepare(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite_%'",
    )
    .all()
    .map(({ name }) => String(name));
  return Object.fromEntries(names.map((name) => [name, content(db, name)]));
}

function content(db: Database, table: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  const json = columns.filter(({ type }) => type === 'JSON').map(({ name }) => String(name));
  const all = table === 'exercises_fts' ? 'rowid, *' : '*';
  return db
    .prepare(`SELECT ${all} FROM ${table} ORDER BY 1`)
    .all()
    .map((row) => {
      const plain: Record<string, unknown> = { ...row };
      for (const name of json) if (typeof plain[name] === 'string') plain[name] = JSON.parse(plain[name]);
      return plain;
    });
}
