import { randomBytes } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { z } from 'zod';
import { log } from '../log.ts';
import type { AskModel } from './ask.ts';

const compress = promisify(gzip);
const count = z.int().nonnegative().optional().catch(undefined);
const Answer = z.object({
  usage: z.object({ prompt_tokens: count, completion_tokens: count }).optional().catch(undefined),
  choices: z
    .array(z.object({ message: z.unknown() }))
    .optional()
    .catch(undefined),
});

function now() {
  return String(BigInt(Date.now()) * 1_000_000n);
}

export type TraceError = 'invalid_answer' | 'unavailable';
type Attributes = Record<string, string | number | undefined>;

// Decode escapes in the model's nested JSON before looking for credentials.
function answerContent(field: string, value: unknown) {
  if (field !== 'content' || typeof value !== 'string' || !value.includes('\\')) return value;
  try {
    return JSON.stringify(JSON.parse(value));
  } catch {
    return value;
  }
}

type Chat = {
  start: string;
  end: string;
  group: string;
  messages: Parameters<AskModel>[0];
  status: number | undefined;
  text: string | undefined;
  data: unknown;
};

/** One ask, including any correction and the router's retries. */
export class Trace {
  private folder: string;
  private kind: string;
  private traceId = randomBytes(16).toString('hex');
  private root = randomBytes(8).toString('hex');
  private start = now();
  private chats: Chat[] = [];
  private secrets = new Set<string>();
  readonly traceparent = `00-${this.traceId}-${this.root}-01`;

  constructor(folder: string, kind: 'plan' | 'workout') {
    this.folder = folder;
    this.kind = kind;
  }

  chat(group: string, messages: Parameters<AskModel>[0], token: string) {
    this.secrets.add(token);
    const start = now();
    return (status: number | undefined, text: string | undefined, data: unknown) => {
      this.chats.push({ group, messages, start, end: now(), status, text, data });
    };
  }

  // Only scrub payloads. OTLP ids must survive intact for the router join.
  private scrub(text: string) {
    for (const secret of this.secrets) {
      // Message content can itself be JSON inside the messages array.
      const escaped = JSON.stringify(secret).slice(1, -1);
      if (escaped !== secret)
        text = text.replaceAll(JSON.stringify(escaped).slice(1, -1), '***').replaceAll(escaped, '***');
      text = text.replaceAll(secret, '***');
    }
    return text.replace(/[a-zA-Z0-9_+=-]{20,}/g, (run) => (/\d/.test(run) ? `${run.slice(0, 6)}***` : run));
  }

  private chatLine({ start, end, group, messages, status, text, data }: Chat) {
    const answer = Answer.safeParse(data).data;
    const output = answer?.choices?.length ? answer.choices.map(({ message }) => message) : data;
    return this.line('chat', start, end, {
      'gen_ai.request.model': group,
      'gen_ai.input.messages': JSON.stringify(messages),
      'gen_ai.output.messages': output === undefined ? text : JSON.stringify(output, answerContent),
      'http.response.status_code': status,
      'gen_ai.usage.input_tokens': answer?.usage?.prompt_tokens,
      'gen_ai.usage.output_tokens': answer?.usage?.completion_tokens,
    });
  }

  private line(name: 'invoke_agent' | 'chat', startTimeUnixNano: string, endTimeUnixNano: string, facts: Attributes) {
    const root = name === 'invoke_agent';
    const attributes = Object.entries({ 'gen_ai.operation.name': name, ...facts }).flatMap(([key, item]) => {
      if (item === undefined) return [];
      const value = typeof item === 'number' ? { intValue: String(item) } : { stringValue: this.scrub(item) };
      return [{ key, value }];
    });
    const span = {
      traceId: this.traceId,
      spanId: root ? this.root : randomBytes(8).toString('hex'),
      parentSpanId: root ? undefined : this.root,
      name,
      kind: root ? 1 : 3,
      startTimeUnixNano,
      endTimeUnixNano,
      attributes,
    };
    return JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] });
  }

  async finish(error?: TraceError) {
    const file = join(this.folder, `trace-${this.traceId}.jsonl.gz`);
    const temporary = `${file}.tmp`;
    try {
      const root = this.line('invoke_agent', this.start, now(), {
        'vires.coach.kind': this.kind,
        'vires.coach.result': error ? 'error' : 'ok',
        'error.type': error,
      });
      const lines = [root, ...this.chats.map((chat) => this.chatLine(chat))];
      await writeFile(temporary, await compress(`${lines.join('\n')}\n`), { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    } catch {
      log('trace unwritten', { traceId: this.traceId });
      await unlink(temporary).catch(() => {});
    }
  }
}
