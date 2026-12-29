import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey, SignJWT } from 'jose';
import { createApp } from '../server/app.ts';
import { readConfig } from '../server/config.ts';
import type { Database } from '../server/db.ts';

const config = readConfig({ VIRES_AUTH_BASE_URL: 'https://sign-in.example', VIRES_WEB_DIST_DIR: 'web' });
const pair = await generateKeyPair('EdDSA');
const key = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'EdDSA' }] });

/** The tables as the Python version makes them, with two invented users: `one` and `two`. */
export function sampleDatabase(): Database {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('test/answers/schema.sql', 'utf8'));
  for (const id of ['one', 'two']) {
    db.prepare('INSERT INTO tenants VALUES (?, ?, ?)').run(id, id, '2028-01-01 00:00:00.000000');
    db.prepare(
      `INSERT INTO users (id, tenant_id, email, display_name, created_at, is_admin, identity_user_id)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(id, id, `${id}@example.com`, `User ${id}`, '2028-01-01 00:00:00.000000', `sign-in-${id}`);
  }
  return db;
}

export function token(user: string, change: { issuer?: string; audience?: string; expires?: string } = {}) {
  return new SignJWT({ email: `${user}@example.com` })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject(`sign-in-${user}`)
    .setIssuer(change.issuer ?? config.auth.url)
    .setAudience(change.audience ?? config.auth.audience)
    .setExpirationTime(change.expires ?? '5m')
    .sign(pair.privateKey);
}

/** Asks the app as a signed-in user, the way the screens do. */
export function sampleApp(db: Database = sampleDatabase(), keys: JWTVerifyGetKey = key) {
  const app = createApp(config, db, keys, '1.2.3');
  return async (path: string, init: RequestInit & { user?: string; token?: string } = {}) => {
    const signed = init.token ?? (await token(init.user ?? 'one'));
    return app.request(path, { ...init, headers: { Authorization: `Bearer ${signed}`, ...init.headers } });
  };
}
