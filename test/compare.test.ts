import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import {
  type Ask,
  addresses,
  CannotCompare,
  compare,
  forgotten,
  nightRecord,
  rows,
  writeRecord,
} from '../server/compare.ts';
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
});

test('the nightly comparison says the same although the Python server shows more than was asked', () => {
  const get = { get: {} };
  const old = {
    paths: { '/app/api/workouts/{session_id}': get, '/app/api/plan/feed-url': get, '/app/api/new/{id}': get },
  };
  assert.deepEqual(forgotten(old, paths), ['/new/:id']);
});

const ended = new Date('2028-05-10T09:01:00Z');
const night = (result: unknown) => nightRecord('night', today, ended, result);
const same = {
  live_release: '0.1.0',
  asked: 9,
  answer_ms: 1.5,
  live_answer_ms: 20,
  differences: [],
  rows: { users: 2 },
};
const unknown = { live_release: null, asked: null, differences: null, answer_ms: null, live_answer_ms: null };

test('a night looks fine in which nothing was compared', () => {
  const { status, summary, findings } = night(same);
  assert.deepEqual({ status, summary, findings }, { status: 'ok', summary: 'both show the same', findings: [] });

  const ways: [unknown, string][] = [
    [new CannotCompare('the Python server ended'), 'the Python server ended'],
    [new TypeError('secret'), 'the comparison ended with an error'],
    ...[undefined, {}, { ...same, asked: 0 }, { ...same, answer_ms: Number.NaN }, { ...same, rows: undefined }].map(
      (result): [unknown, string] => [result, 'the result does not fit the form'],
    ),
  ];
  for (const [result, detail] of ways) {
    const record = night(result);
    assert.equal(record.status, 'attention');
    assert.deepEqual(record.findings, [{ key: 'compare', detail }]);
    assert.deepEqual(record.rows, [
      { table: 'day', key: '2028-05-10', day: '2028-05-10', release: '0.0.0', ...unknown },
    ]);
  }
});

test('the record tells what someone recorded', async () => {
  const other: Ask = async (path) => {
    const { status, body } = await ask(path);
    return { status, body: JSON.parse(JSON.stringify(body).replace(/:"[^"]*"/g, ':"secret"')) };
  };
  const differences = [...(await compare(['/templates'], ask, other)).values()];
  const record = night({ ...same, differences, rows: rows(db) });
  assert.equal(record.status, 'attention');
  assert.deepEqual(
    record.findings.find(({ key }) => key === '/templates [].name'),
    { key: '/templates [].name', detail: 'times: 1, for example /templates' },
  );
  const text = JSON.stringify(record);
  const names = db.prepare('SELECT name FROM workout_templates').all();
  for (const told of ['secret', ...names.map(({ name }) => String(name))]) assert.ok(!text.includes(told));
});

test('the record is filed under the date in UTC', (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = 'America/Los_Angeles';
  const late = new Date('2028-05-11T05:00:00Z');
  assert.equal(nightRecord('night', late, late, same).rows.at(-1)?.key, '2028-05-10');
});

test('a reader finds half a record', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-record-'));
  const file = join(folder, 'record.json');
  const write = fs.writeFileSync;
  t.after(() => {
    fs.writeFileSync = write;
    syncBuiltinESMExports();
    rmSync(folder, { recursive: true });
  });
  writeRecord(file, night(same));
  fs.writeFileSync = (path, data) => {
    write(path, String(data).slice(0, 20));
    throw new Error('ENOSPC');
  };
  syncBuiltinESMExports();
  assert.throws(() => writeRecord(file, night(undefined)), /ENOSPC/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), night(same));
  assert.deepEqual(readdirSync(folder), ['record.json']);
});

test('the record is written through a link, or over a file, that was already beside it', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-record-'));
  const file = join(folder, 'record.json');
  const uuid = crypto.randomUUID;
  t.after(() => {
    crypto.randomUUID = uuid;
    syncBuiltinESMExports();
    rmSync(folder, { recursive: true });
  });
  writeRecord(file, night(same));
  crypto.randomUUID = () => '0-0-0-0-0';
  syncBuiltinESMExports();
  symlinkSync(file, `${file}.0-0-0-0-0`);
  assert.throws(() => writeRecord(file, night(undefined)), /EEXIST/);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), night(same));
  assert.deepEqual(readdirSync(folder), ['record.json', 'record.json.0-0-0-0-0']);
});

test('the record replaces the database', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-record-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const [live, link] = [join(folder, 'vires.db'), join(folder, 'link')];
  writeFileSync(live, 'recorded');
  symlinkSync(live, link);
  const runs = [
    [live, live],
    [live, link],
    [link, live],
    [link, `${live}-wal`],
  ].map(([database = '', file = '']) =>
    once(spawn(process.execPath, ['server/compare.ts', database, 'uvicorn', file, 'night']), 'exit'),
  );
  for (const [code] of await Promise.all(runs)) assert.equal(code, 1);
  assert.equal(readFileSync(live, 'utf8'), 'recorded');
  assert.deepEqual(readdirSync(folder), ['link', 'vires.db']);
});

test('the program ends well without a record, or badly with one', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-record-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const run = (file: string) =>
    once(spawn(process.execPath, ['server/compare.ts', join(folder, 'no.db'), 'uvicorn', file, 'night']), 'exit');
  const file = join(folder, 'record.json');
  const ends = await Promise.all([run(file), run(join(folder, 'missing', 'record.json'))]);
  assert.deepEqual(ends, [
    [0, null],
    [1, null],
  ]);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).status, 'attention');
});
