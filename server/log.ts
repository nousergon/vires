import { randomUUID } from 'node:crypto';

const run = randomUUID();

/** One JSON line per key step, with the id of this run. Never pass a secret or an outside service's own error text. */
export function log(step: string, facts: Record<string, string | number | boolean | null> = {}): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), run, step, ...facts }));
}
