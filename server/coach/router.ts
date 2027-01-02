import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { Config } from '../config.ts';
import { log } from '../log.ts';
import { type AskModel, unavailable } from './ask.ts';

const Completion = z.object({
  choices: z.array(z.object({ finish_reason: z.string(), message: z.unknown() })),
});
const Message = z.object({ content: z.string().nullable(), refusal: z.string().nullish() });

function failed(status: number | string): never {
  log('router failed', { status });
  throw unavailable();
}

/** Node's fetch speaks OpenAI Chat Completions to the router; the router chooses the model. */
export function router({ url, group, keyFile }: NonNullable<Config['router']>, tracesPath?: string): AskModel {
  const address = `${url.replace(/\/+$/, '')}/chat/completions`;
  const askModel: AskModel = async (messages, schema, kind, trace) => {
    // One deadline for reading the credential, both attempts and the response body.
    const signal = AbortSignal.timeout(180_000);
    const key = await readFile(keyFile, { encoding: 'utf8', signal }).catch(() => failed('credential'));
    const token = key.trim();
    if (!/^[!-~]+$/.test(token)) failed('credential');
    const body = JSON.stringify({
      model: group,
      messages,
      max_tokens: 4096,
      // Thinking counts toward max_tokens and must leave room for the answer.
      reasoning_effort: 'low',
      response_format: { type: 'json_schema', json_schema: { name: 'coach', schema } },
    });
    for (let attempt = 0; ; attempt++) {
      const endChat = trace?.chat(group, messages, token);
      let response: Response | undefined;
      let text: string | undefined;
      let data: unknown;
      try {
        response = await fetch(address, {
          method: 'POST',
          headers: {
            ...(trace && { traceparent: trace.traceparent }),
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'krepis-call-site': `vires coach ${kind}`,
          },
          body,
          signal,
          redirect: 'manual',
        });
        if (response.ok || endChat) {
          try {
            text = await response.text();
            data = JSON.parse(text);
          } catch (error) {
            // A broken or non-JSON error body must not change the retry decision.
            if (response.ok) throw error;
          }
        } else await response.body?.cancel().catch(() => {});
      } catch (error) {
        if (signal.aborted) failed('timeout');
        if (error instanceof SyntaxError) failed('invalid response');
        if (!attempt) continue;
        failed('connection');
      } finally {
        endChat?.(response?.status, text, data);
      }
      const { status } = response;
      if (!response.ok) {
        if (!attempt && (status === 429 || (status >= 500 && status < 600))) continue;
        failed(status);
      }
      const choice = Completion.safeParse(data).data?.choices[0];
      if (!choice) failed(status);
      // Let ask request a correction without sending a partial answer back.
      if (choice.finish_reason !== 'stop') return null;
      const message = Message.safeParse(choice.message).data;
      if (!message || message.refusal) failed(status);
      if (!message.content) return null;
      try {
        const answer: unknown = JSON.parse(message.content);
        // The router screens prompts. Only guard against an echo of our own credential here.
        if (!JSON.stringify(answer).includes(JSON.stringify(token).slice(1, -1))) return answer;
      } catch {
        return null;
      }
      failed(status);
    }
  };
  return Object.assign(askModel, { tracesPath });
}
