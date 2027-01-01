import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { type Ask, addresses, compare, forgotten, readPrevious, record, rows } from '../server/compare.ts';
import { readConfig } from '../server/config.ts';
import { sampleDatabase } from './sample.ts';

const db = sampleDatabase();
const today = new Date('2028-05-10T09:00:00Z');
const config = readConfig({ VIRES_DEV_AUTH_BYPASS: 'true', VIRES_DEV_USER_ID: 'one' });
const app = createApp(config, { db, now: () => today }, { version: '1.2.3', webFolder: 'web' });
const paths = addresses(db, today);
const ask: Ask = async (path) => {
  const answer = await app.request(`/app/api${path}`);
  return { status: answer.status, body: await answer.json() };
};

const result = {
  asked: paths.length,
  live_release: '1.2.3',
  answer_ms: 0,
  live_answer_ms: 1.2,
  differences: [],
  rows: rows(db),
};

test('the nightly comparison leaves out something that the app shows', () => {
  const shown = app.routes.filter(({ method }) => method === 'GET').map(({ path }) => path);
  const asked = new Set(paths.map((path) => `/app/api${path.replace(/\?.*/, '').replace(/\/\d+/g, '/:id')}`));
  const left = shown.filter((path) => path.startsWith('/app/api/') && !asked.has(path));
  assert.deepEqual(left, []);
});

test('the nightly comparison misses a difference or a failure, or tells what someone recorded', async () => {
  assert.deepEqual([...(await compare(paths, ask, ask)).keys()], []);

  const changed: Ask = async (path) => {
    const { status, body } = await ask(path);
    if (path === '/plan/programs') return { status: 500, body: null };
    const text = JSON.stringify(body);
    return {
      status,
      body: JSON.parse(path === '/templates' ? text.replace(/"name":"[^"]*"/, '"name":"secret"') : text),
    };
  };
  const found = [...(await compare(paths, changed, changed)).values()];
  assert.deepEqual(found, [{ where: '/plan/programs status 500 and 500', times: 1, example: '/plan/programs' }]);
  const differs = [...(await compare(['/templates'], ask, changed)).values()];
  assert.deepEqual(differs, [{ where: '/templates [].name', times: 1, example: '/templates' }]);
  const report = record('nightly', today, today, { ...result, differences: [...found, ...differs] });
  assert.equal(report.status, 'attention');
  assert.equal(dayRow(report).nights, 0);
  assert.deepEqual(report.findings, [
    { key: '/plan/programs status 500 and 500', detail: '1 × /plan/programs' },
    { key: '/templates [].name', detail: '1 × /templates' },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test('a repeated difference names a private field inside a plan change or loses its count', async () => {
  const before: Ask = async () => ({ status: 200, body: [{ detail: { secret: 1 } }] });
  const after: Ask = async () => ({ status: 200, body: [{ detail: {} }] });
  const found = await compare(['/coach/programs/1/changes', '/coach/programs/2/changes'], before, after);
  const report = record('nightly', today, today, { ...result, asked: 2, differences: [...found.values()] });
  assert.deepEqual(report.findings, [
    { key: '/coach/programs/:id/changes [].detail', detail: '2 × /coach/programs/1/changes' },
  ]);
  assert.equal(report.rows.find((row) => row.table === 'day')?.differences, 1);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});

test('the nightly comparison says the same although the Python server shows more than was asked', () => {
  const get = { get: {} };
  const old = {
    paths: { '/app/api/workouts/{session_id}': get, '/app/api/plan/feed-url': get, '/app/api/new/{id}': get },
  };
  assert.deepEqual(forgotten(old, paths), ['/new/:id']);
  assert.throws(() => forgotten({ paths: { '/health': get } }, paths), /listed no API addresses/);
});

test('a matching night loses the table counts or swaps the live and new times', () => {
  const start = new Date(2028, 4, 10, 23, 59);
  const end = new Date(2028, 4, 11);
  assert.deepEqual(record('nightly', start, end, result), {
    schema_version: 1,
    check_id: 'nightly',
    label: 'Old and new Vires',
    status: 'ok',
    ran_at: start.toISOString(),
    generated_utc: end.toISOString(),
    cadence_minutes: 1440,
    deep_link: null,
    summary: 'both show the same',
    findings: [],
    rows: [
      ...Object.entries(result.rows).map(([key, rows]) => ({ table: 'recorded', key, rows })),
      {
        table: 'day',
        key: '2028-05-10',
        day: '2028-05-10',
        release: '0.0.0',
        live_release: '1.2.3',
        asked: paths.length,
        differences: 0,
        nights: 1,
        answer_ms: 0,
        live_answer_ms: 1.2,
      },
    ],
  });
});

function dayRow(report: ReturnType<typeof record>) {
  const row = report.rows.find((row) => row.table === 'day');
  assert.ok(row);
  return row;
}

test('the seven nights count a day twice, skip one, or go on over a new release', (t) => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  const run = (day: Date, previous?: unknown) => record('nightly', day, day, result, previous);
  for (const start of [new Date(2028, 2, 12), new Date(2028, 10, 5)]) {
    const next = new Date(start);
    next.setDate(next.getDate() + 1);
    assert.notEqual(start.getTimezoneOffset(), next.getTimezoneOffset());
    const first = run(start);
    dayRow(first).nights = 6;
    const seventh = run(next, first);
    assert.equal(dayRow(seventh).nights, 7);
    assert.equal(dayRow(run(next, seventh)).nights, 7);
    const later = new Date(next);
    later.setDate(later.getDate() + 1);
    assert.equal(dayRow(run(later, first)).nights, 1);
    assert.equal(dayRow(run(next, { ...first, status: 'attention' })).nights, 1);
    dayRow(first).release = 'another';
    assert.equal(dayRow(run(next, first)).nights, 1);
  }
});

test('a broken earlier record stops every later one', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'previous');
  const run = () => dayRow(record('nightly', today, today, result, readPrevious(file))).nights;
  assert.equal(run(), 1);
  const previous = record('nightly', today, today, result);
  dayRow(previous).nights = 6;
  const line = JSON.stringify(previous);
  writeFileSync(file, line);
  assert.equal(run(), 6);
  for (const broken of ['', line.slice(0, line.length / 2), line.replace('"nights":6', '"nights":"6"')]) {
    writeFileSync(file, broken);
    assert.equal(run(), 1);
  }
});

test('a night looks fine in which nothing was compared', () => {
  for (const bad of [
    undefined,
    new Error('secret'),
    { ...result, asked: 0 },
    { ...result, live_release: '' },
    { ...result, live_answer_ms: undefined },
    { ...result, answer_ms: NaN },
    { ...result, differences: [{ where: 'secret', times: 1 }] },
    { ...result, rows: {} },
    { ...result, rows: { users: -1 } },
  ]) {
    const report = record('nightly', today, today, bad);
    assert.equal(report.status, 'attention');
    assert.deepEqual(report.findings, [{ key: 'compare', detail: 'not compared' }]);
    const day = today.toLocaleDateString('en-CA');
    assert.deepEqual(report.rows, [
      {
        table: 'day',
        key: day,
        day,
        release: '0.0.0',
        live_release: null,
        asked: null,
        differences: null,
        nights: 0,
        answer_ms: null,
        live_answer_ms: null,
      },
    ]);
    assert.doesNotMatch(JSON.stringify(report), /secret/);
  }
});

test('a missing database or Python server leaves the caller without a record', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-test-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'secret.db');
  const run = () => {
    const child = spawnSync(process.execPath, ['server/compare.ts', file, join(folder, 'secret'), 'nightly'], {
      encoding: 'utf8',
    });
    assert.equal(child.status, 0);
    assert.doesNotMatch(child.stdout + child.stderr, /secret/);
    const report = JSON.parse(child.stdout);
    assert.equal(report.status, 'attention');
    return report.findings;
  };
  assert.deepEqual(run(), [{ key: 'compare', detail: 'not compared' }]);
  await backup(db, file);
  assert.deepEqual(run(), [{ key: 'compare', detail: 'the Python server ended, or did not answer' }]);
});
