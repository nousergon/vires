import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { router } from './coach/router.ts';
import { CannotStart, readConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { log } from './log.ts';

/** The build puts the release's version here. */
declare const __VERSION__: string | undefined;
const built = typeof __VERSION__ === 'string';
const version = built ? __VERSION__ : '0.0.0';
// Beside this file, not a setting: a wrong folder would show its files to everyone.
const webFolder = join(import.meta.dirname, built ? '../web' : '../web/dist');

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
  const coach = config.router ? { askModel: router(config.router, config.tracesPath) } : {};
  const app = createApp(config, { db, now: () => new Date(), ...coach }, { version, webFolder });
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
  log('not started', { reason: reason(error), error: kind(error) });
  process.exitCode = 1;
}

function reason(error: unknown): string {
  if (error instanceof CannotStart) return error.message;
  if (kind(error) === 'ERR_SQLITE_ERROR')
    return 'The database is missing or older than this version. Run the migrations.';
  return 'unexpected';
}

/** `EADDRINUSE` for a taken port. Never the message, which can hold a path or a value. */
function kind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  return 'code' in error ? String(error.code) : error.name;
}
