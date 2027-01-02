import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runnerImport } from 'vite';
import { createApp } from '../server/app.ts';
import { readConfig } from '../server/config.ts';
import { sampleDatabase, token } from './sample.ts';

type Screens = { api: Record<string, (...values: unknown[]) => unknown> };

/** An id where it is put in an address, and an empty body where it is sent as JSON. */
const value = { toString: () => '1' };

test('a screen asks for an address that the new server lacks', async (t) => {
  const config = readConfig({ VIRES_DEV_AUTH_BYPASS: 'true' });
  const app = createApp(
    config,
    { db: sampleDatabase(), now: () => new Date() },
    { version: '1.2.3', webFolder: 'web' },
  );
  // Without the names of the ids, which the screens don't know.
  const served = new Set(app.routes.map(({ method, path }) => `${method} ${path.replace(/:\w+/g, ':id')}`));

  const signed = await token('one');
  let asked: string[] = [];
  t.mock.method(globalThis, 'fetch', async (address: string, init?: RequestInit) => {
    if (address.endsWith('/api/auth/token')) return Response.json({ token: signed });
    // Only a whole number is an id: `/workouts/tags` is not `/workouts/:id`.
    asked.push(`${init?.method ?? 'GET'} ${address.replace(/\?.*/, '').replace(/\/\d+(?=\/|$)/g, '/:id')}`);
    return Response.json({});
  });

  // The screens' code is written for Vite, so Node can't import it by itself.
  const { module } = await runnerImport<Screens>('/src/lib/api.ts', { root: 'web', configFile: false });
  const calls = Object.entries(module.api);
  assert.ok(calls.length > 0, 'api has no functions');
  const wrong: string[] = [];
  for (const [name, call] of calls) {
    asked = [];
    try {
      await call(...Array(call.length).fill(value));
    } catch {
      // It may refuse the empty answer. What it asked for counts.
    }
    if (asked.length === 0) wrong.push(`${name} asks for nothing`);
    for (const address of asked) if (!served.has(address)) wrong.push(`${name} asks for ${address}`);
  }
  assert.deepEqual(wrong, []);
});
