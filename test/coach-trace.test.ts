import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { router } from '../server/coach/router.ts';
import { CannotStart, readConfig } from '../server/config.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

const key = 'invented-router-key-2028-zq';
const escapedKey = key.replace('k', '\\u006b');
const plan = {
  name: 'Training',
  phases: [{ start_date: '2028-05-15', duration_weeks: 1, schedule: [{ template_id: 1, weekday: 'monday' }] }],
};

function completion(answer: unknown, usage?: object) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }], usage });
}

function coach(
  t: TestContext,
  reply: (request: Request) => Response | Promise<Response>,
  folderSetting: 'present' | 'missing' | 'unset' = 'present',
) {
  const folder = mkdtempSync(join(tmpdir(), 'vires-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const keyFile = join(folder, 'key');
  writeFileSync(keyFile, key);
  const { tracesPath } = readConfig({
    VIRES_DEV_AUTH_BYPASS: 'true',
    VIRES_TRACES_PATH:
      folderSetting === 'unset' ? undefined : folderSetting === 'missing' ? join(folder, 'missing') : folder,
  });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => reply(new Request(url, init)));
  const askModel = router({ url: 'https://router.example', group: 'training', keyFile }, tracesPath);
  const db = sampleDatabase();
  // Avoid an accidental seven-character match with the test key in the training context.
  db.exec(
    "UPDATE objectives SET name = 'Sample Peak' WHERE name = 'Invented Peak'; UPDATE workout_sessions SET name = 'Sample Ridge' WHERE name = 'Invented Ridge'",
  );
  const request = sampleApp({ askModel, db });
  return {
    request,
    ask: () =>
      request('/app/api/coach/generate', { method: 'POST', body: JSON.stringify({ message: 'Private request' }) }),
    files: () =>
      readdirSync(folder)
        .filter((name) => name !== 'key')
        .map((name) => {
          const text = gunzipSync(readFileSync(join(folder, name))).toString();
          const spans = text
            .trimEnd()
            .split('\n')
            .map((line) => {
              const { resourceSpans } = JSON.parse(line);
              const [span] = resourceSpans[0].scopeSpans[0].spans;
              assert.equal(name, `trace-${span.traceId}.jsonl.gz`);
              assert.match(span.spanId, /^[a-f0-9]{16}$/);
              assert.ok(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano));
              const attributes = Object.fromEntries(
                span.attributes.map(({ key, value }: { key: string; value: Record<string, string> }) => [
                  key,
                  value.stringValue ?? value.intValue,
                ]),
              );
              return { ...span, attributes };
            });
          const [root, ...chats] = spans;
          assert.equal(root.name, 'invoke_agent');
          assert.doesNotMatch(JSON.stringify(root), /Private request|one@example/);
          for (const chat of chats) {
            assert.equal(chat.name, 'chat');
            assert.equal(chat.parentSpanId, root.spanId);
            assert.equal(chat.attributes['gen_ai.request.model'], 'training');
          }
          return { root, chats, text };
        }),
  };
}

function only<T>(files: T[]) {
  assert.equal(files.length, 1);
  assert.ok(files[0]);
  return files[0];
}

test('a 503 retry keeps both router calls under one root and omits unreported usage', async (t) => {
  const headers: (string | null)[] = [];
  const { ask, files } = coach(t, (request) => {
    headers.push(request.headers.get('traceparent'));
    return headers.length === 1 ? new Response('busy', { status: 503 }) : completion(plan, { prompt_tokens: 120 });
  });
  assert.equal((await ask()).status, 200);
  const { root, chats } = only(files());
  assert.equal(root.attributes['vires.coach.kind'], 'plan');
  assert.equal(root.attributes['vires.coach.result'], 'ok');
  assert.match(root.traceId, /^[a-f0-9]{32}$/);
  assert.deepEqual(headers, Array(2).fill(`00-${root.traceId}-${root.spanId}-01`));
  assert.deepEqual(
    chats.map((chat) => chat.attributes['http.response.status_code']),
    ['503', '200'],
  );
  assert.equal(chats[0].attributes['gen_ai.output.messages'], 'busy');
  assert.equal(chats[1].attributes['gen_ai.usage.input_tokens'], '120');
  assert.ok(!('gen_ai.usage.output_tokens' in chats[1].attributes));
});

test('the second chat includes the correction and its own usage', async (t) => {
  let calls = 0;
  const { ask, files } = coach(t, () => (++calls === 1 ? completion({}) : completion(plan, { completion_tokens: 31 })));
  assert.equal((await ask()).status, 200);
  const { chats } = only(files());
  assert.equal(chats.length, 2);
  assert.match(chats[1].attributes['gen_ai.input.messages'], /Correct the plan/);
  assert.equal(chats[1].attributes['gen_ai.usage.output_tokens'], '31');
});

test('an echoed credential is removed in full before shortening other long tokens', async (t) => {
  const { ask, files } = coach(t, () =>
    completion({ ...plan, name: `${key} abc_+=-1234567890123 abcdefghijklmnopqrst` }),
  );
  assert.equal((await ask()).status, 503);
  const { text, root, chats } = only(files());
  assert.equal(root.attributes['error.type'], 'unavailable');
  assert.ok(!text.includes(key));
  const output = chats[0].attributes['gen_ai.output.messages'];
  for (let i = 0; i <= key.length - 7; i++) assert.ok(!text.includes(key.slice(i, i + 7)));
  assert.match(output, /\*\*\* abc_\+=\*\*\* abcdefghijklmnopqrst/);
});

test('JSON escapes cannot hide an echoed credential from redaction', async (t) => {
  const content = JSON.stringify({ ...plan, name: key }).replace(key, escapedKey);
  const { ask, files } = coach(t, () => Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] }));
  assert.equal((await ask()).status, 503);
  const { text } = only(files());
  assert.ok(!text.includes('invented-router'));
});

test('a JSON refusal retains reported usage and omits a malformed count', async (t) => {
  const body = JSON.stringify({ error: key, usage: { prompt_tokens: 12, completion_tokens: -1 } });
  const { ask, files } = coach(t, () => new Response(body.replace(key, escapedKey), { status: 400 }));
  assert.equal((await ask()).status, 503);
  const { chats } = only(files());
  assert.equal(chats.length, 1);
  assert.match(chats[0].attributes['gen_ai.output.messages'], /"error":"\*\*\*"/);
  assert.equal(chats[0].attributes['gen_ai.usage.input_tokens'], '12');
  assert.ok(!('gen_ai.usage.output_tokens' in chats[0].attributes));
});

test('an absent trace folder logs one safe failure and keeps the answer', async (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  const { ask } = coach(t, () => completion(plan), 'missing');
  assert.equal((await ask()).status, 200);
  const failures = lines.map((line) => JSON.parse(line)).filter((line) => line.step === 'trace unwritten');
  assert.equal(failures.length, 1);
  assert.match(failures[0].traceId, /^[a-f0-9]{32}$/);
  assert.deepEqual(Object.keys(failures[0]).sort(), ['run', 'step', 'time', 'traceId']);
});

test('a relative trace folder stops startup without printing its value', () => {
  assert.throws(
    () => readConfig({ VIRES_TRACES_PATH: 'private' }),
    (error) => error instanceof CannotStart && error.message === 'Not usable: VIRES_TRACES_PATH',
  );
});

test('overlapping malformed responses keep separate traces with the original text', async (t) => {
  let calls = 0;
  const { ask, files } = coach(t, () => new Response(`invalid ${++calls}`));
  const responses = await Promise.all([ask(), ask()]);
  assert.deepEqual(
    responses.map((response) => response.status),
    [503, 503],
  );
  const traces = files();
  assert.equal(new Set(traces.map(({ root }) => root.traceId)).size, 2);
  assert.deepEqual(traces.map(({ chats }) => chats[0].attributes['gen_ai.output.messages']).sort(), [
    'invalid 1',
    'invalid 2',
  ]);
});

test('a deadline leaves the interrupted chat without a made-up HTTP status', async (t) => {
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const { ask, files } = coach(t, (request) => {
    controller.abort();
    request.signal.throwIfAborted();
    throw new Error('Expected the router signal');
  });
  assert.equal((await ask()).status, 503);
  const { root, chats } = only(files());
  assert.equal(root.attributes['vires.coach.result'], 'error');
  assert.equal(chats.length, 1);
  assert.ok(!('http.response.status_code' in chats[0].attributes));
});

test('two rejected workout answers leave one failed workout trace', async (t) => {
  const { request, files } = coach(t, () => completion({}));
  const body = JSON.stringify({ message: 'Easy day', date: '2028-05-15' });
  assert.equal((await request('/app/api/coach/workout', { method: 'POST', body })).status, 502);
  const { root, chats } = only(files());
  assert.equal(root.attributes['vires.coach.kind'], 'workout');
  assert.equal(root.attributes['error.type'], 'invalid_answer');
  assert.equal(chats.length, 2);
});

test('an unset folder sends no traceparent and writes no file', async (t) => {
  const { ask, files } = coach(
    t,
    (request) => {
      assert.equal(request.headers.has('traceparent'), false);
      return completion(plan);
    },
    'unset',
  );
  assert.equal((await ask()).status, 200);
  assert.deepEqual(files(), []);
});
