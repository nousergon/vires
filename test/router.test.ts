import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { router } from '../server/coach/router.ts';
import { CannotStart, readConfig } from '../server/config.ts';
import { sampleApp } from './sample.ts';

const key = 'invented-router-key';
const plan = {
  name: 'Training',
  phases: [{ start_date: '2028-05-15', duration_weeks: 1, schedule: [{ template_id: 1, weekday: 'monday' }] }],
};

const settings = {
  VIRES_ROUTER_URL: 'http://127.0.0.1/v1',
  VIRES_ROUTER_GROUP: 'training',
  VIRES_ROUTER_KEY_FILE: join(import.meta.filename, 'key'),
};
const env = { VIRES_DEV_AUTH_BYPASS: 'true', ...settings };
const generatePath = '/app/api/coach/generate';
const post = { method: 'POST', body: JSON.stringify({ message: 'Private request' }) };

test('missing or blank router settings disable only the coach', () => {
  for (const name of Object.keys(settings)) {
    for (const unset of [undefined, '']) assert.equal(readConfig({ ...env, [name]: unset }).router, undefined);
  }
});

test('a query or fragment cannot hide the completions path from the router', () => {
  for (const suffix of ['?', '#', '?query', '#fragment']) {
    assert.throws(() => readConfig({ ...env, VIRES_ROUTER_URL: settings.VIRES_ROUTER_URL + suffix }), CannotStart);
  }
});

test('an unreadable key file gives a 503 without exposing its path', async () => {
  const { router: config } = readConfig(env);
  assert.ok(config);
  const response = await sampleApp({ askModel: router(config) })(generatePath, post);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { detail: 'The coach is not available' });
});

async function coach(t: TestContext, reply: RequestListener) {
  const folder = mkdtempSync(join(tmpdir(), 'vires-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const keyFile = join(folder, 'key');
  writeFileSync(keyFile, `${key}\n`);
  const server = createServer(reply).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const { router: settings } = readConfig({
    ...env,
    VIRES_ROUTER_URL: `http://127.0.0.1:${address.port}/v1/`,
    VIRES_ROUTER_KEY_FILE: keyFile,
  });
  assert.ok(settings);
  const request = sampleApp({ askModel: router(settings) });
  return () => request(generatePath, post);
}

for (const [status, attempts] of [
  [400, 1],
  [429, 2],
  [503, 2],
] as const) {
  test(`a ${status} refusal gets ${attempts === 1 ? 'no retry' : 'one retry'} and exposes neither text nor key`, async (t) => {
    const lines: string[] = [];
    t.mock.method(console, 'log', (line: string) => lines.push(line));
    let calls = 0;
    const generate = await coach(t, (req, res) => {
      calls++;
      assert.equal(req.headers.authorization, `Bearer ${key}`);
      res.writeHead(status).end(`Private refusal ${req.headers.authorization}`);
    });
    const response = await generate();
    assert.equal(calls, attempts);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { detail: 'The coach is not available' });
    assert.doesNotMatch(lines.join(''), /Private/);
    assert.ok(!lines.join('').includes(key));
    const failures = lines.map((line) => JSON.parse(line)).filter((event) => event.step === 'router failed');
    assert.deepEqual(
      failures.map((event) => event.status),
      [status],
    );
  });
}

test('a lost connection repeats the same authenticated plan request once', { timeout: 5_000 }, async (t) => {
  const bodies: string[] = [];
  const generate = await coach(t, async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, `Bearer ${key}`);
    assert.equal(req.headers['content-type'], 'application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    bodies.push(body);
    // The request stream has ended; destroy the socket to drop the connection before replying.
    if (bodies.length === 1) return req.socket.destroy();
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan) } }] }));
  });
  assert.equal((await generate()).status, 200);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  const body = JSON.parse(bodies[0] ?? '');
  assert.equal(body.model, settings.VIRES_ROUTER_GROUP);
  assert.equal(body.max_tokens, 4096);
  assert.match(body.messages[1].content, /Private request/);
  assert.equal(body.response_format.type, 'json_schema');
  assert.ok(body.response_format.json_schema.schema.properties.phases);
});

test('even a usable plan marked as cut off gets one correction and then a 502', async (t) => {
  let calls = 0;
  const generate = await coach(t, (_req, res) => {
    calls++;
    const message = calls === 1 ? { content: JSON.stringify(plan) } : {};
    res.end(JSON.stringify({ choices: [{ finish_reason: 'length', message }] }));
  });
  assert.equal((await generate()).status, 502);
  assert.equal(calls, 2);
});
