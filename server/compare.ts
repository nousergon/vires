/**
 * Asks the Python server and this one for everything they show, on two copies of one database, and says where their
 * answers differ. It prints one line: whether they are the same, the places where not, and how many rows each table has.
 * It never prints what someone recorded. Run every night until the switch, then it goes with the Python server.
 *
 *     node compare.mjs vires.db /path/to/uvicorn
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Plan } from '../shared/plan.ts';
import { RecordWindow } from '../shared/record.ts';
import type { Database } from './db.ts';
import { log } from './log.ts';

const PORTS = { old: 8541, new: 8542 };
type Name = keyof typeof PORTS;
const START_SECONDS = 120;
const DAY = 86_400_000;

/** Why nothing was compared, in words of ours. */
class CannotCompare extends Error {}

type Answer = { status: number; body: unknown };
export type Ask = (path: string) => Promise<Answer>;
type Difference = { where: string; times: number; example: string };

/** Every address that shows something, with each id in the database. Another person's id must be refused by both. */
export function addresses(db: Database, today: Date): string[] {
  const ids = (table: string, path: (id: number) => string[]) =>
    db
      .prepare(`SELECT id FROM ${table} ORDER BY id`)
      .all()
      .flatMap(({ id }) => path(Number(id)));
  const [sessions] = db.prepare('SELECT count(*) AS n FROM workout_sessions').all();
  const pages = Array.from({ length: Math.floor(Number(sessions?.n) / 100) + 1 }, (_, page) => page * 100);
  return [
    '/auth/me',
    '/settings',
    '/constraints',
    ...['open', 'active', 'improving', 'resolved', 'all'].map((status) => `/ailments?status=${status}`),
    '/ailments/pending-check-ins',
    '/exercises',
    ...ids('exercises', (id) => [`/exercises/${id}`, `/exercises/${id}/similar`, `/exercises/${id}/history?limit=50`]),
    '/templates',
    ...ids('workout_templates', (id) => [`/templates/${id}`]),
    '/objectives',
    '/objectives/active',
    ...ids('objectives', (id) => [`/objectives/${id}`]),
    ...pages.map((offset) => `/workouts?limit=100&offset=${offset}`),
    '/workouts/tags',
    '/workouts/activity-templates',
    ...ids('workout_sessions', (id) => [`/workouts/${id}`]),
    ...RecordWindow.options.map((window) => `/records?window=${window}`),
    ...months(db, today).map(([start, end]) => `/plan/calendar?start=${start}&end=${end}`),
    ...ids('planned_workouts', (id) => [`/plan/planned/${id}`]),
    '/plan/programs',
    ...ids('programs', (id) => [`/coach/programs/${id}/changes`]),
  ];
}

/** The first and last day of each month, from the first thing on the calendar to the last, and a year from today. */
function months(db: Database, today: Date): [string, string][] {
  const range = db
    .prepare(
      `SELECT min(day) AS first, max(day) AS last FROM (
        SELECT date(started_at) AS day FROM workout_sessions UNION SELECT scheduled_date FROM planned_workouts
        UNION SELECT target_date FROM objectives UNION SELECT event_end_date FROM objectives
        UNION SELECT onset_date FROM ailment_episodes UNION SELECT ?)`,
    )
    .get(new Date(today.getTime() + 365 * DAY).toISOString().slice(0, 10));
  const { first, last } = z.object({ first: z.iso.date(), last: z.iso.date() }).parse(range);
  const found: [string, string][] = [];
  for (let day = new Date(`${first.slice(0, 7)}-01`); day.toISOString().slice(0, 10) <= last; ) {
    const next = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1));
    found.push([day.toISOString().slice(0, 10), new Date(next.getTime() - DAY).toISOString().slice(0, 10)]);
    day = next;
  }
  return found;
}

/** Adds the places where the two answer differently, each once. A failure is one, also when both fail alike. */
export async function compare(paths: string[], older: Ask, newer: Ask, found = new Map<string, Difference>()) {
  for (const path of paths) {
    const [before, after] = [await older(path), await newer(path)];
    const pattern = path.replace(/\?.*/, '').replace(/\/\d+/g, '/:id');
    for (const place of new Set(differences(before, after, pattern.includes(':id')))) {
      const where = `${pattern} ${place}`;
      const known = found.get(where);
      if (known) known.times++;
      else found.set(where, { where, times: 1, example: path });
    }
  }
  return found;
}

function differences(before: Answer, after: Answer, mayRefuse: boolean): string[] {
  if (before.status === 200 && after.status === 200) return places(before.body, after.body, '');
  // An id can be another person's. Why it is refused may be said in other words.
  if (mayRefuse && before.status === 404 && after.status === 404) return [];
  return [`status ${before.status} and ${after.status}`];
}

/** The names of the fields that differ, never what is in them. */
function places(before: unknown, after: unknown, at: string): string[] {
  if (isDeepStrictEqual(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length !== after.length) return [`${at}[] length`];
    return before.flatMap((item, index) => places(item, after[index], `${at}[]`));
  }
  const [a, b] = [Fields.safeParse(before), Fields.safeParse(after)];
  if (!a.success || !b.success) return [at || 'answer'];
  if (at.endsWith('.spec')) {
    // A plan from before the phases reads the same in both.
    const [c, d] = [Plan.safeParse(before), Plan.safeParse(after)];
    if (c.success && d.success && isDeepStrictEqual(c.data, d.data)) return [];
  }
  const names = new Set([...Object.keys(a.data), ...Object.keys(b.data)]);
  return [...names].flatMap((name) => places(a.data[name], b.data[name], `${at}.${name}`));
}
const Fields = z.record(z.string(), z.unknown());

/** How much is recorded in each part, so that Brian can see what is used. */
export function rows(db: Database): Record<string, number> {
  const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'").all();
  return Object.fromEntries(
    tables
      .map(({ name }) => String(name))
      .filter((name) => !name.startsWith('sqlite_'))
      .map((name) => [name, Number(db.prepare(`SELECT count(*) AS n FROM "${name}"`).get()?.n)]),
  );
}

/** Starts a server, and gives back how to ask it. `children` has it from the first moment, so that it always ends. */
async function started(name: Name, command: string[], env: Record<string, string>, children: ChildProcess[]) {
  const [program = '', ...options] = command;
  const child = spawn(program, options, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'] });
  children.push(child);
  const stopped = new AbortController();
  for (const event of ['error', 'exit'])
    child.on(event, () => stopped.abort(new CannotCompare(`the ${name} server didn't start, or ended`)));
  const { signal } = stopped;
  const address = `http://127.0.0.1:${PORTS[name]}`;
  const release = await ready(name, address, signal);
  const spent = { ms: 0 };
  const ask: Ask = async (path) => {
    const start = performance.now();
    const response = await fetch(`${address}/app/api${path}`, { signal });
    const text = await response.text();
    spent.ms += performance.now() - start;
    return { status: response.status, body: response.ok ? JSON.parse(text) : null };
  };
  return { child, release, ask, spent };
}

async function ready(name: Name, address: string, signal: AbortSignal): Promise<string> {
  for (let second = 0; second < START_SECONDS; second++) {
    const response = await fetch(`${address}/health`, { signal }).catch(() => undefined);
    signal.throwIfAborted();
    if (response?.ok) return z.object({ version: z.string() }).parse(await response.json()).version;
    await wait(1000);
  }
  throw new CannotCompare(`the ${name} server didn't answer in ${START_SECONDS} seconds`);
}

async function ended(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exit = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await exit;
}

async function main(database: string, uvicorn: string) {
  const folder = mkdtempSync(join(tmpdir(), 'vires-compare-'));
  const file = (name: string) => join(folder, `${name}.db`);
  const children: ChildProcess[] = [];
  try {
    const live = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
    await backup(live, file('copy'));
    live.close();
    const db = new DatabaseSync(file('copy'), { readOnly: true });
    const users = z
      .array(z.object({ id: z.string(), tenant_id: z.string() }))
      .min(1)
      .parse(db.prepare('SELECT id, tenant_id FROM users ORDER BY id').all());
    const paths = addresses(db, new Date());
    const found = new Map<string, Difference>();
    const releases = { old: '', new: '' };
    const ms = { old: 0, new: 0 };
    for (const user of users) {
      const run = async (name: Name, command: string[]) => {
        copyFileSync(file('copy'), file(name));
        const env = {
          VIRES_DATABASE_URL: `sqlite:///${file(name)}`,
          VIRES_DEV_AUTH_BYPASS: 'true',
          VIRES_DEV_USER_ID: user.id,
          VIRES_DEV_TENANT_ID: user.tenant_id,
          VIRES_PORT: String(PORTS[name]),
        };
        return started(name, command, env, children);
      };
      const older = await run('old', [
        uvicorn,
        'api.main:app',
        '--host',
        '127.0.0.1',
        '--port',
        String(PORTS.old),
        '--log-level',
        'warning',
      ]);
      const main = join(import.meta.dirname, import.meta.filename.endsWith('.ts') ? 'main.ts' : 'main.mjs');
      const newer = await run('new', [process.execPath, main]);
      await compare(paths, older.ask, newer.ask, found);
      for (const [name, server] of [
        ['old', older],
        ['new', newer],
      ] as const) {
        releases[name] = server.release;
        ms[name] += server.spent.ms / paths.length / users.length;
        await ended(server.child);
      }
    }
    const recorded = rows(db);
    db.close();
    const round = (value: number) => Math.round(value * 10) / 10;
    console.log(
      JSON.stringify({
        same: found.size === 0,
        asked: paths.length * users.length,
        users: users.length,
        releases,
        answer_ms: { old: round(ms.old), new: round(ms.new) },
        differences: [...found.values()],
        rows: recorded,
      }),
    );
    if (found.size) process.exitCode = 1;
  } finally {
    await Promise.all(children.map(ended));
    rmSync(folder, { recursive: true });
  }
}

if (import.meta.main) {
  const [database, uvicorn] = process.argv.slice(2);
  if (!database || !uvicorn) throw new Error('Usage: node compare.mjs vires.db /path/to/uvicorn');
  await main(database, uvicorn).catch((error: unknown) => {
    // Only what kind of error and where: its message can hold what someone recorded.
    const { name, stack } = error instanceof Error ? error : { name: 'unknown', stack: '' };
    const at = stack
      ?.split('\n')
      .find((line) => line.startsWith('    at '))
      ?.trim();
    log('not compared', { reason: error instanceof CannotCompare ? error.message : name, at: at ?? '' });
    process.exitCode = 1;
  });
}
