import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { createApp, type Outside } from '../server/app.ts';
import { readConfig } from '../server/config.ts';
import type { Database } from '../server/db.ts';

const SIGN_IN = 'https://sign-in.example';
const pair = await generateKeyPair('EdDSA');
const key = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'EdDSA' }] });

/** Six invented weeks of the user `one`, and a little of `two`, up to Wednesday 2028-05-10, 9:00 UTC. */
export function sampleDatabase(): Database {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('test/answers/sample.sql', 'utf8'));
  return db;
}

export function token(
  user: string,
  change: { email?: string; issuer?: string; audience?: string; expires?: string } = {},
) {
  return new SignJWT({ email: change.email ?? `${user}@example.com` })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject(`sign-in-${user}`)
    .setIssuer(change.issuer ?? SIGN_IN)
    .setAudience(change.audience ?? SIGN_IN)
    .setExpirationTime(change.expires ?? '1h')
    .sign(pair.privateKey);
}

/** Asks the app as a signed-in user, the way the screens do. */
export function sampleApp(outside: Partial<Outside> = {}, keys: JWTVerifyGetKey = key, settings = {}) {
  const config = readConfig({ VIRES_AUTH_BASE_URL: SIGN_IN, ...settings });
  const program = { version: '1.2.3', webFolder: resolve('web') };
  const { db = sampleDatabase(), now = () => new Date('2028-05-10T09:00:00Z') } = outside;
  const app = createApp(config, { ...outside, db, now }, program, keys);
  return async (path: string, init: RequestInit & { user?: string; token?: string } = {}) => {
    const signed = init.token ?? (await token(init.user ?? 'one'));
    return app.request(path, { ...init, headers: { Authorization: `Bearer ${signed}`, ...init.headers } });
  };
}
