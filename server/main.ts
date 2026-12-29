import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { signInKeys } from './auth.ts';
import { readConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { log } from './log.ts';

/** The build puts the release's version here. */
declare const __VERSION__: string | undefined;
const version = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0';

const config = readConfig(process.env);
const db = openDatabase(config.databaseFile);
const app = createApp(config, { db, now: () => new Date() }, signInKeys(config), version);
const server = serve({ fetch: app.fetch, port: config.port, hostname: '127.0.0.1' }, () =>
  log('started', { version, port: config.port }),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      log('stopped');
    });
  });
}
