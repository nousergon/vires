import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { z } from 'zod';
import type { Database } from '../server/db.ts';
import { Plan } from '../shared/plan.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

/** The parts of `requests.json` that this version answers. A change that builds one adds its name. */
const BUILT = [
  'who is signed in',
  'settings',
  'limits',
  'injuries: reading',
  'injuries: saving',
  'exercises: reading',
  'exercises: saving',
  'routines: reading',
  'routines: saving',
  'goals: reading',
  'goals: saving',
  'plan: reading',
  'plan: saving',
  'coach: a new plan',
  'coach: a changed plan',
  'history',
  'workout: starting and sets',
  'workout: exercises',
  'workout: finishing',
  'activities',
  'records',
];

const Row = z.record(z.string(), z.unknown());
const Requests = z.object({
  start: z.iso.datetime({ offset: true }),
  parts: z.array(
    z.object({
      part: z.string(),
      requests: z
        .array(
          z.object({
            method: z.string(),
            path: z.string(),
            body: z.unknown().optional(),
            user: z.string().default('one'),
            status: z.number(),
            model: z.unknown().optional(),
            answer: z.unknown().optional(),
          }),
        )
        .min(1),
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
    // The Python recorder stubs generate_spec before grounding. Give its carry answer a real search hit.
    if (name === 'coach: a changed plan')
      db.exec(`UPDATE objectives SET demands_profile = '{"search_terms":["farmer"]}' WHERE id = 1`);
    const before = tables(db);
    let time = Date.parse(start);
    let model: unknown;
    const ask = sampleApp({ db, now: () => new Date(time), askModel: async () => model });
    for (const { method, path, body, user, status, answer, model: recorded } of part.requests) {
      model = recorded;
      const where = `${method} ${path} of ${user}`;
      const got = await ask(`/app/api${path}`, { method, user, ...(body ? { body: JSON.stringify(body) } : {}) });
      time += 60_000;
      const text = await got.text();
      assert.equal(got.status, status, `${where}: ${text}`);
      if (status === 204) assert.equal(text, '', where);
      // Why a body is refused may be said in other words.
      else if (status !== 422) assert.deepEqual(normalize(JSON.parse(text)), normalize(answer), where);
    }
    // `saved` has the tables that the Python version changed. Every other one must be as it was.
    assert.deepEqual(normalize(tables(db)), normalize({ ...before, ...part.saved }));
  });
}

// The Python version gives the sets of a started workout no identity. Those in requests.json are invented.
const INVENTED = /^(a{8}|b{8})-/;

// Python can return a flat spec in a preview or a stored program.
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key === 'client_uuid') return [key, INVENTED.test(String(item)) ? item : null];
      return [key, key === 'spec' && item !== null ? Plan.parse(item) : normalize(item)];
    }),
  );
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
