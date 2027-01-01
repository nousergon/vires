import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { matchedRoutes } from 'hono/route';
import type { JWTVerifyGetKey } from 'jose';
import { z } from 'zod';
import { type Signed, signedIn } from './auth.ts';
import type { AskModel } from './coach/ask.ts';
import type { Config } from './config.ts';
import type { Database } from './db.ts';
import { log } from './log.ts';
import { calendar } from './routes/calendar.ts';
import { coach } from './routes/coach.ts';
import { exercises } from './routes/exercises.ts';
import { goals } from './routes/goals.ts';
import { limits } from './routes/limits.ts';
import { me } from './routes/me.ts';
import { plan, programs } from './routes/plan.ts';
import { records } from './routes/records.ts';
import { routines } from './routes/routines.ts';
import { settings } from './routes/settings.ts';
import { workouts } from './routes/workouts.ts';

/** What a part of the app may use. A test puts its own in. */
export type Outside = { db: Database; now: () => Date; askModel?: AskModel };

/** `exercises` owns the catalog. `workouts` owns sessions, and their activities, exercises and sets. `plan` owns scheduled workouts, which `workouts` starts and adapts. */
const parts = [me, settings, limits, exercises, routines, goals, workouts, records, calendar, plan, programs, coach];

/** What this program is: its version, and the folder with the built screens that belong to it. */
export type Program = { version: string; webFolder: string };

export function createApp(config: Config, outside: Outside, program: Program, keys?: JWTVerifyGetKey) {
  const { version, webFolder } = program;
  const api = new Hono<Signed>();
  api.use(async (c, next) => {
    const start = performance.now();
    await next();
    const ms = Math.round(performance.now() - start);
    // The pattern of the address, not the address, which can hold what someone typed.
    const route = matchedRoutes(c).find(({ path }) => path.startsWith('/app/api/') && !path.endsWith('*'));
    log('request', { method: c.req.method, route: route?.path ?? 'unknown', status: c.res.status, ms });
  });
  api.use(signedIn(config.signIn, outside, keys));
  for (const part of parts) api.route('/', part(outside, config));

  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ detail: error.message }, error.status);
    if (error instanceof z.ZodError) return c.json({ detail: z.prettifyError(error) }, 422);
    log('failed', { method: c.req.method, error: error.name, at: error.stack?.split('\n')[1]?.trim() ?? '' });
    return c.json({ detail: 'Something went wrong' }, 500);
  });
  app.notFound((c) => c.json({ detail: 'Not Found' }, 404));
  app.get('/health', (c) => c.json({ status: 'ok', service: 'vires', version }));
  app.get('/app/version', async (c) => {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
    return c.json({ buildId: await buildId(webFolder) });
  });
  app.route('/app/api', api);
  app.all('/app/api/*', (c) => c.notFound());
  const files = serveStatic({ root: webFolder, rewriteRequestPath: (path) => path.slice('/app'.length) });
  // An older screen may ask for a file that is gone. The page in its place would be kept as that file.
  app.get('/app/assets/*', files, (c) => c.notFound());
  // The screens have addresses of their own, which the browser's part reads.
  app.get('/app/*', files, async (c) => c.html(await readFile(join(webFolder, 'index.html'), 'utf8')));
  return app;
}

/** Tells an open screen that a newer one is out. */
async function buildId(webFolder: string): Promise<string> {
  try {
    const file: unknown = JSON.parse(await readFile(join(webFolder, 'version.json'), 'utf8'));
    return z.object({ buildId: z.string().min(1) }).parse(file).buildId;
  } catch {
    return 'unknown';
  }
}
