import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Config } from '../config.ts';
import { log } from '../log.ts';
import { type AskModel, unavailable } from './ask.ts';

const Completion = z.object({
  choices: z.array(z.object({ finish_reason: z.string(), message: z.unknown() })),
});
const Message = z.object({ content: z.string().nullable() });

function failed(status: number | string): never {
  log('router failed', { status });
  throw unavailable();
}

/** The router speaks OpenAI Chat Completions and chooses the model for the group. */
export function router({ url, group, keyFile }: NonNullable<Config['router']>): AskModel {
  const address = `${url.replace(/\/+$/, '')}/chat/completions`;
  return async (messages, schema) => {
    const signal = AbortSignal.timeout(180_000);
    const key = await readFile(keyFile, { encoding: 'utf8', signal }).catch(() => failed('credential'));
    const token = key.trim();
    if (!/^[!-~]+$/.test(token)) failed('credential');
    const body = JSON.stringify({
      model: group,
      messages,
      max_tokens: 4096,
      response_format: { type: 'json_schema', json_schema: { name: 'plan', schema } },
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      let data: unknown;
      try {
        response = await fetch(address, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body,
          signal,
          redirect: 'manual',
        });
        if (response.ok) data = await response.json();
      } catch (error) {
        if (signal.aborted) failed('timeout');
        if (error instanceof SyntaxError) failed('invalid response');
        if (!attempt) continue;
        failed('connection');
      }
      const { status } = response;
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (!attempt && (status === 429 || (status >= 500 && status < 600))) continue;
        failed(status);
      }
      const choice = Completion.safeParse(data).data?.choices[0];
      if (!choice) failed(status);
      // Let ask request a correction without sending a partial plan back.
      if (choice.finish_reason !== 'stop') return null;
      const message = Message.safeParse(choice.message).data;
      if (!message) failed(status);
      const { content } = message;
      if (!content) return null;
      try {
        const answer: unknown = JSON.parse(content);
        if (!JSON.stringify(answer).includes(JSON.stringify(token).slice(1, -1))) return answer;
      } catch {
        return null;
      }
      failed(status);
    }
  };
}
