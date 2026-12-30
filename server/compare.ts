/**
 * Asks the Python server and this one for everything they show, on two copies of one database, and says where their
 * answers differ. The last line it prints says whether they are the same, the places where not, and how many rows each
 * table has.
 * It never prints what someone recorded. Run every night until the switch, then it goes with the Python server.
 *
 *     node compare.mjs vires.db /path/to/uvicorn
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { type IncomingMessage, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { text } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createAdaptorServer } from '@hono/node-server';
import { z } from 'zod';
import { Plan } from '../shared/plan.ts';
import { RecordWindow } from '../shared/record.ts';
import { createApp } from './app.ts';
import { readConfig } from './config.ts';
import { type Database, openDatabase } from './db.ts';
import { log } from './log.ts';

/** The build puts the release's version here. */
declare const __VERSION__: string | undefined;
const version = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0';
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
    const address = pattern(path);
    for (const place of new Set(differences(before, after, address.includes(':id')))) {
      const where = `${address} ${place}`;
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
  // The names inside these are someone's own words.
  if (/\.(demands_profile|detail)$/.test(at)) return [at];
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

/** The Python server's parts that the new one leaves out on purpose. Any other that nobody asks for is a difference. */
const LEFT_OUT = [
  '/exercises/search', // the phone searches in the list it has
  '/routes/search',
  '/push/public-key',
  '/plan/feed-url',
  '/plan/feed/:id.ics',
  '/coach/programs/:id/replan-check',
];

function pattern(path: string): string {
  return path.replace(/\?.*/, '').replace(/\/\d+(?=\/|$)/g, '/:id');
}

/** What the Python server can show and nobody asks it for. */
export function forgotten(description: unknown, paths: string[]): string[] {
  const { paths: described } = z.object({ paths: z.record(z.string(), Fields) }).parse(description);
  const asked = new Set([...paths.map(pattern), ...LEFT_OUT]);
  return Object.entries(described)
    .filter(([path, methods]) => path.startsWith('/app/api/') && 'get' in methods)
    .map(([path]) => path.slice('/app/api'.length).replace(/\{\w+\}/g, ':id'))
    .filter((path) => !asked.has(path));
}

/** Asks a server at a socket in our own folder, which no other user of the machine can open. */
function asker(socketPath: string) {
  const spent = { ms: 0 };
  const get = async (path: string): Promise<Answer> => {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      request({ socketPath, path }, resolve).on('error', reject).end();
    });
    const body = await text(response);
    const status = response.statusCode ?? 0;
    return { status, body: status === 200 ? JSON.parse(body) : null };
  };
  // Only what both servers are asked counts, not the start or the list of addresses.
  const ask: Ask = async (path) => {
    const start = performance.now();
    const answer = await get(`/app/api${path}`);
    spent.ms += performance.now() - start;
    return answer;
  };
  return { spent, get, ask };
}

async function python(uvicorn: string, socket: string, env: Record<string, string>) {
  // Nothing of our own surroundings but what a program needs, and none of its words: an error there can hold a value.
  const { PATH = '', HOME = '' } = process.env;
  const child = spawn(uvicorn, ['api.main:app', '--uds', socket], { env: { PATH, HOME, ...env }, stdio: 'ignore' });
  process.once('exit', () => child.kill());
  let gone = false;
  for (const event of ['error', 'exit']) child.on(event, () => (gone = true));
  const server = asker(socket);
  const Health = z.object({ body: z.object({ version: z.string() }) });
  for (let second = 0; second < START_SECONDS && !gone; second++) {
    const answer = Health.safeParse(await server.get('/health').catch(() => undefined));
    if (answer.success) return { ...server, child, release: answer.data.body.version };
    await wait(1000);
  }
  throw new CannotCompare('the Python server ended, or did not answer');
}

async function main(database: string, uvicorn: string) {
  const folder = mkdtempSync(join(tmpdir(), 'vires-compare-'));
  const file = (name: string) => join(folder, name);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1));
  process.once('exit', () => rmSync(folder, { recursive: true, force: true }));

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
  const spent = { old: 0, new: 0 };
  let release = '';
  for (const [number, user] of users.entries()) {
    const env = (name: string) => {
      copyFileSync(file('copy'), file(name));
      return {
        VIRES_DATABASE_URL: `sqlite:///${file(name)}`,
        VIRES_DEV_AUTH_BYPASS: 'true',
        VIRES_DEV_USER_ID: user.id,
        VIRES_DEV_TENANT_ID: user.tenant_id,
      };
    };
    const older = await python(uvicorn, file(`old-${number}`), env('old.db'));
    release = older.release;
    for (const path of forgotten((await older.get('/openapi.json')).body, paths))
      found.set(path, { where: `${path} not asked`, times: 1, example: path });

    const config = readConfig(env('new.db'));
    const own = openDatabase(config.databaseFile);
    const app = createApp(config, { db: own, now: () => new Date() }, { version, webFolder: folder });
    const server = createAdaptorServer({ fetch: app.fetch }).listen(file(`new-${number}`));
    await once(server, 'listening');
    const newer = asker(file(`new-${number}`));

    await compare(paths, older.ask, newer.ask, found);
    spent.old += older.spent.ms;
    spent.new += newer.spent.ms;
    server.close();
    own.close();
    const ended = once(older.child, 'exit');
    older.child.kill();
    await ended;
  }
  const asked = paths.length * users.length;
  const mean = (ms: number) => Math.round((ms / asked) * 10) / 10;
  console.log(
    JSON.stringify({
      same: found.size === 0,
      asked,
      releases: { old: release, new: version },
      answer_ms: { old: mean(spent.old), new: mean(spent.new) },
      differences: [...found.values()],
      rows: rows(db),
    }),
  );
  if (found.size) process.exitCode = 1;
}

if (import.meta.main) {
  const [database, uvicorn] = process.argv.slice(2);
  if (!database || !uvicorn) throw new Error('Usage: node compare.mjs vires.db /path/to/uvicorn');
  await main(database, uvicorn).catch((error: unknown) => {
    // Only what kind of error and where: its message can hold what someone recorded.
    const { name, stack } = error instanceof Error ? error : { name: 'unknown', stack: '' };
    const at = stack?.split('\n').find((line) => line.startsWith('    at '));
    log('not compared', { reason: error instanceof CannotCompare ? error.message : name, at: at?.trim() ?? '' });
    process.exit(1);
  });
}
