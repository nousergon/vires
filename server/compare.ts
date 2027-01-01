/**
 * Asks the Python server and this one for everything they show, on two copies of one database, and says where their
 * answers differ. The last line it prints says whether they are the same, the places where not, and how many rows each
 * table has.
 * It never prints what someone recorded. Run every night until the switch, then it goes with the Python server.
 *
 *     node compare.mjs vires.db /path/to/uvicorn NAME [PREVIOUS]
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

/** The build puts the release's version here. */
declare const __VERSION__: string | undefined;
const version = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0';
const START_SECONDS = 120;
const DAY = 86_400_000;

/** Why nothing was compared, in words of ours. */
class CannotCompare extends Error {}

type Answer = { status: number; body: unknown };
export type Ask = (path: string) => Promise<Answer>;
const Name = z.string().regex(/\S/);
const Count = z.int().nonnegative();
const Milliseconds = z.number().nonnegative();
const Difference = z.strictObject({ where: Name, times: z.int().positive(), example: z.string().startsWith('/') });
type Difference = z.infer<typeof Difference>;

const Result = z.strictObject({
  asked: z.int().positive(),
  live_release: Name,
  answer_ms: Milliseconds,
  live_answer_ms: Milliseconds,
  differences: z.array(Difference),
  rows: z.record(Name, Count).refine((tables) => Object.keys(tables).length > 0),
});

const Report = z.object({
  schema_version: z.literal(1),
  check_id: Name,
  label: z.literal('Old and new Vires'),
  status: z.enum(['ok', 'attention']),
  ran_at: z.iso.datetime(),
  generated_utc: z.iso.datetime(),
  cadence_minutes: z.literal(1440),
  deep_link: z.null(),
  summary: z.string().max(1000),
  findings: z.array(z.object({ key: Name, detail: Name })),
  rows: z.array(
    z.discriminatedUnion('table', [
      z.object({ table: z.literal('recorded'), key: Name, rows: Count }),
      z.object({
        table: z.literal('day'),
        key: z.iso.date(),
        day: z.iso.date(),
        release: Name.nullable(),
        live_release: Name.nullable(),
        asked: Result.shape.asked.nullable(),
        differences: Count.nullable(),
        nights: Count,
        answer_ms: Milliseconds.nullable(),
        live_answer_ms: Milliseconds.nullable(),
      }),
    ]),
  ),
});

export function readPrevious(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function nights(name: string, day: string, release: string | null, previous: unknown) {
  const report = Report.safeParse(previous).data;
  if (!report || report.check_id !== name || report.status !== 'ok' || report.findings.length) return 1;
  const days = report.rows.filter((row) => row.table === 'day');
  const [last] = days;
  if (!last || days.length !== 1 || report.rows.length < 2 || last.key !== last.day || last.release !== release)
    return 1;
  if (
    last.differences !== 0 ||
    !last.asked ||
    !last.live_release ||
    last.answer_ms === null ||
    last.live_answer_ms === null
  )
    return 1;
  if (last.day === day) return Math.max(1, last.nights);
  // ISO dates parse at UTC midnight, even when the local day lasted 23 or 25 hours.
  if (Date.parse(day) - Date.parse(last.day) === DAY && last.nights < Number.MAX_SAFE_INTEGER) return last.nights + 1;
  return 1;
}

/** Only a complete comparison can say the two agree. Never include a rejected value or an error message. */
export function record(name: string, started: Date, finished: Date, result: unknown, previous?: unknown) {
  const day = started.toLocaleDateString('en-CA');
  const release = Name.safeParse(version).data ?? null;
  const measured = release ? Result.safeParse(result).data : undefined;
  const reason = result instanceof CannotCompare ? result.message : 'not compared';
  const findings = measured
    ? measured.differences.map(({ where, times, example }) => ({ key: where, detail: `${times} × ${example}` }))
    : [{ key: 'compare', detail: reason }];
  return Report.parse({
    schema_version: Report.shape.schema_version.value,
    check_id: name,
    label: Report.shape.label.value,
    status: findings.length ? 'attention' : 'ok',
    ran_at: started.toISOString(),
    generated_utc: finished.toISOString(),
    cadence_minutes: Report.shape.cadence_minutes.value,
    deep_link: null,
    summary: !measured ? reason : findings.length ? `differences in ${findings.length} places` : 'both show the same',
    findings,
    rows: [
      ...Object.entries(measured?.rows ?? {}).map(([key, rows]) => ({ table: 'recorded', key, rows })),
      {
        table: 'day',
        key: day,
        day,
        release,
        live_release: measured?.live_release ?? null,
        asked: measured?.asked ?? null,
        differences: measured?.differences.length ?? null,
        nights: findings.length ? 0 : nights(name, day, release, previous),
        answer_ms: measured?.answer_ms ?? null,
        live_answer_ms: measured?.live_answer_ms ?? null,
      },
    ],
  });
}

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
  const shown = Object.entries(described)
    .filter(([path, methods]) => path.startsWith('/app/api/') && 'get' in methods)
    .map(([path]) => path.slice('/app/api'.length).replace(/\{\w+\}/g, ':id'));
  if (!shown.length) throw new CannotCompare('the Python server listed no API addresses');
  return shown.filter((path) => !asked.has(path));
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
  const Health = z.object({ body: z.object({ version: Name }) });
  for (let second = 0; second < START_SECONDS && !gone; second++) {
    const answer = Health.safeParse(await server.get('/health').catch(() => undefined));
    if (answer.success) return { ...server, child, release: answer.data.body.version };
    await wait(1000);
  }
  throw new CannotCompare('the Python server ended, or did not answer');
}

async function main(database: string, uvicorn: string, started: Date): Promise<z.infer<typeof Result>> {
  const folder = mkdtempSync(join(tmpdir(), 'vires-compare-'));
  const file = (name: string) => join(folder, name);
  process.once('exit', () => rmSync(folder, { recursive: true, force: true }));

  const live = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
  await backup(live, file('copy'));
  live.close();
  const db = new DatabaseSync(file('copy'), { readOnly: true });
  const users = z
    .array(z.object({ id: z.string(), tenant_id: z.string() }))
    .min(1)
    .parse(db.prepare('SELECT id, tenant_id FROM users ORDER BY id').all());
  const paths = addresses(db, started);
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
  return {
    asked,
    live_release: release,
    answer_ms: mean(spent.new),
    live_answer_ms: mean(spent.old),
    differences: [...found.values()],
    rows: rows(db),
  };
}

if (import.meta.main) {
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1));
  process.stdout.on('error', () => process.exit(1));
  const [database, uvicorn, name, path, extra] = process.argv.slice(2);
  if (!database || !uvicorn || !name?.trim() || extra !== undefined) {
    console.error('Usage: node compare.mjs vires.db /path/to/uvicorn NAME [PREVIOUS]');
    process.exit(1);
  }
  const started = new Date();
  const result = await main(database, uvicorn, started).catch((error: unknown) =>
    error instanceof CannotCompare ? error : null,
  );
  try {
    const previous = path ? readPrevious(path) : undefined;
    const line = JSON.stringify(record(name, started, new Date(), result, previous));
    // A failed comparison can leave a server listening. Wait for the whole line before stopping it.
    process.stdout.write(`${line}\n`, (error) => process.exit(error ? 1 : 0));
  } catch {
    process.exit(1);
  }
}
