import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Outside } from './app.ts';
import type { Config, SignInService } from './config.ts';
import { row } from './db.ts';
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

function byToken(service: SignInService, { db }: Outside, keys = publicKeys(service)) {
  const account = row(db, z.object({ id: z.string() }), 'SELECT id FROM users WHERE identity_user_id = ?');
  return async (header: string | undefined): Promise<string> => {
    const token = header?.match(/^bearer +(\S+) *$/i)?.[1];
    if (!token) throw new HTTPException(401, { message: 'Not authenticated' });
    const { payload } = await jwtVerify(token, orUnavailable(keys), {
      algorithms: ['EdDSA'],
      issuer: service.url,
      audience: service.audience,
      requiredClaims: ['exp', 'sub'],
    }).catch((error: unknown) => {
      throw error instanceof HTTPException ? error : new HTTPException(401, { message: 'Invalid or expired token' });
    });
    const user = payload.sub && account(payload.sub);
    if (!user) throw new HTTPException(403, { message: 'There is no account for this sign-in yet' });
    return user.id;
  };
}

/** A token with a key that the service doesn't have is a bad token. Anything else that goes wrong here is our trouble. */
function orUnavailable(keys: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (...token) => {
    try {
      return await keys(...token);
    } catch (error) {
      if (error instanceof errors.JWKSNoMatchingKey) throw error;
      log('sign-in keys not usable');
      throw new HTTPException(503, { message: 'Sign-in is not available right now' });
    }
  };
}
