import { existsSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { readConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { CannotStart, log } from './log.ts';

/** The build puts the release's version here. */
declare const __VERSION__: string | undefined;
const version = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0';

try {
  start();
} catch (error) {
  failed(error);
}

function start() {
  // Next to the program's folder on a developer's computer, as for the Python server. A set variable wins.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = readConfig(process.env);
  const db = openDatabase(config.databaseFile);
  const app = createApp(config, { db, now: () => new Date() }, version);
  const server = serve({ fetch: app.fetch, port: config.port, hostname: '127.0.0.1' }, () =>
    log('started', { version, port: config.port }),
  );
  server.on('error', failed);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      server.close(() => {
        db.close();
        log('stopped');
      });
    });
  }
}

function failed(error: unknown) {
  log('not started', { reason: error instanceof CannotStart ? error.message : 'unexpected', error: kind(error) });
  process.exitCode = 1;
}

/** `EADDRINUSE` for a taken port. Never the message, which can hold a path or a value. */
function kind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  return 'code' in error ? String(error.code) : error.name;
}
