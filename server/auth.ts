import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Config } from './config.ts';
import { type Database, row } from './db.ts';
import { log } from './log.ts';

export type Signed = { Variables: { user: string } };

/** The public keys of the shared sign-in service, fetched when needed and kept for five minutes. */
export function signInKeys(config: Config): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${config.auth.url}/api/auth/jwks`), {
    cacheMaxAge: 300_000,
    // The service's own guard refuses a program that doesn't say its name.
    headers: { 'User-Agent': 'vires-api/1.0 (+https://vires.nousergon.ai)' },
  });
}

/** Lets a request through only with a valid token, and tells the routes whose it is. */
export function signedIn(config: Config, db: Database, keys: JWTVerifyGetKey) {
  return createMiddleware<Signed>(async (c, next) => {
    c.set('user', config.devUser ?? (await userOf(c.req.header('Authorization'))));
    await next();
  });

  async function userOf(header: string | undefined): Promise<string> {
    const token = header?.match(/^bearer +(\S+) *$/i)?.[1];
    if (!token) throw new HTTPException(401, { message: 'Not authenticated' });
    const verified = await jwtVerify(token, keys, {
      algorithms: ['EdDSA'],
      issuer: config.auth.url,
      audience: config.auth.audience,
      requiredClaims: ['exp', 'sub'],
    }).catch(refuse);
    if (!verified.payload.sub) throw new HTTPException(401, { message: 'Invalid or expired token' });
    const user = row(
      db,
      z.object({ id: z.string() }),
      'SELECT id FROM users WHERE identity_user_id = ?',
      verified.payload.sub,
    );
    if (!user) throw new HTTPException(403, { message: 'This account has no data here yet' });
    return user.id;
  }
}

/** A bad token sends someone to sign in again. Keys that can't be fetched are our trouble, not theirs. */
function refuse(error: unknown): never {
  const fetched = error instanceof errors.JOSEError && !['ERR_JWKS_TIMEOUT', 'ERR_JOSE_GENERIC'].includes(error.code);
  if (fetched) throw new HTTPException(401, { message: 'Invalid or expired token' });
  log('sign-in keys not fetched');
  throw new HTTPException(503, { message: 'Sign-in is not available right now' });
}
