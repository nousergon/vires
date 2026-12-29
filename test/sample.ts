import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { createApp, type Outside } from '../server/app.ts';
import { readConfig } from '../server/config.ts';
import type { Database } from '../server/db.ts';

const config = readConfig({ VIRES_AUTH_BASE_URL: 'https://sign-in.example', VIRES_WEB_DIST_DIR: 'web' });
const pair = await generateKeyPair('EdDSA');
const key = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'EdDSA' }] });

/** Six invented weeks of the user `one`, and a little of `two`, up to Wednesday 2028-05-10, 9:00 UTC. */
export function sampleDatabase(): Database {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('test/answers/sample.sql', 'utf8'));
  return db;
}

export function token(user: string, change: { issuer?: string; audience?: string; expires?: string } = {}) {
  return new SignJWT({ email: `${user}@example.com` })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject(`sign-in-${user}`)
    .setIssuer(change.issuer ?? config.auth.url)
    .setAudience(change.audience ?? config.auth.audience)
    .setExpirationTime(change.expires ?? '1h')
    .sign(pair.privateKey);
}

/** Asks the app as a signed-in user, the way the screens do. */
export function sampleApp(outside: Partial<Outside> = {}, keys: JWTVerifyGetKey = key) {
  const usual = { db: sampleDatabase(), now: () => new Date('2028-05-10T09:00:00Z') };
  const app = createApp(config, { ...usual, ...outside }, keys, '1.2.3');
  return async (path: string, init: RequestInit & { user?: string; token?: string } = {}) => {
    const signed = init.token ?? (await token(init.user ?? 'one'));
    return app.request(path, { ...init, headers: { Authorization: `Bearer ${signed}`, ...init.headers } });
  };
}
