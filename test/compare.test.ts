import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { type Ask, addresses, compare, forgotten } from '../server/compare.ts';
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
