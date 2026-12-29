import { randomUUID } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Outside } from './app.ts';
import type { Config, SignInService } from './config.ts';
import { type Database, row, storedMoment, transaction } from './db.ts';
import { log } from './log.ts';

export type Signed = { Variables: { user: string } };

/** The public keys of the sign-in service, fetched when needed. */
function publicKeys({ url, keySeconds }: SignInService): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${url}/api/auth/jwks`), {
    cacheMaxAge: keySeconds * 1000,
    // The service's own guard refuses a program that doesn't say its name.
    headers: { 'User-Agent': 'vires-api/1.0' },
  });
}

/** Lets a request through only with a valid token, and tells the routes whose it is. */
export function signedIn(signIn: Config['signIn'], outside: Outside, keys?: JWTVerifyGetKey) {
  const userOf = 'skippedAs' in signIn ? () => signIn.skippedAs : byToken(signIn, outside, keys);
  return createMiddleware<Signed>(async (c, next) => {
    c.set('user', await userOf(c.req.header('Authorization')));
    await next();
  });
}

function byToken(service: SignInService, outside: Outside, keys = publicKeys(service)) {
  return async (header: string | undefined): Promise<string> => {
    const token = header?.match(/^bearer +(\S+) *$/i)?.[1];
    if (!token) throw new HTTPException(401, { message: 'Not authenticated' });
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ['EdDSA'],
      issuer: service.url,
      audience: service.audience,
      requiredClaims: ['exp', 'sub'],
    }).catch(refuse);
    if (!payload.sub) throw new HTTPException(401, { message: 'Invalid or expired token' });
    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
    return knownUser(outside.db, payload.sub) ?? firstSignIn(outside, payload.sub, email);
  };
}

const User = z.object({ id: z.string(), identity_user_id: z.string().nullable() });

function knownUser(db: Database, signInId: string): string | undefined {
  return row(db, User, 'SELECT id, identity_user_id FROM users WHERE identity_user_id = ?', signInId)?.id;
}

/** Links an account that has only the email so far, or makes a new one. */
function firstSignIn({ db, now }: Outside, signInId: string, email: string | null): string {
  return transaction(db, () => {
    // Another request, or the Python server, may have been faster.
    const known = knownUser(db, signInId);
    if (known) return known;
    const same = row(db, User, 'SELECT id, identity_user_id FROM users WHERE email = ?', email);
    if (same?.identity_user_id) {
      // The sign-in service made a new account for this address. It must not get the old one's data by itself.
      const message = 'This email is already linked to a different identity — contact the administrator.';
      throw new HTTPException(409, { message });
    }
    if (same) {
      db.prepare('UPDATE users SET identity_user_id = ? WHERE id = ?').run(signInId, same.id);
      return same.id;
    }
    const [user, tenant, created] = [randomUUID(), randomUUID(), storedMoment(now())];
    db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').run(tenant, email ?? signInId, created);
    db.prepare(
      'INSERT INTO users (id, tenant_id, email, identity_user_id, is_admin, created_at) VALUES (?, ?, ?, ?, 0, ?)',
    ).run(user, tenant, email, signInId, created);
    return user;
  });
}

/** A bad token sends someone to sign in again. Keys that can't be fetched are our trouble, not theirs. */
function refuse(error: unknown): never {
  const fetched = error instanceof errors.JOSEError && !['ERR_JWKS_TIMEOUT', 'ERR_JOSE_GENERIC'].includes(error.code);
  if (fetched) throw new HTTPException(401, { message: 'Invalid or expired token' });
  log('sign-in keys not fetched');
  throw new HTTPException(503, { message: 'Sign-in is not available right now' });
}
