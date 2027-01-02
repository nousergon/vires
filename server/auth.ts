import { randomUUID } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Outside } from './app.ts';
import type { Config, SignInService } from './config.ts';
import { dayOf } from './day.ts';
import { row, timestamp, transaction } from './db.ts';
import { log } from './log.ts';

export type Owner = { user: string; tenant: string };
export type Signed = { Variables: Owner & { dayOf: ReturnType<typeof dayOf> } };

/** The public keys of the sign-in service, fetched when needed. */
function publicKeys({ url, keySeconds }: SignInService): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${url}/api/auth/jwks`), {
    cacheMaxAge: keySeconds * 1000,
    // The service's own guard refuses a program that doesn't say its name.
    headers: { 'User-Agent': 'vires-api/1.0' },
  });
}

const User = z.object({ id: z.string(), tenant_id: z.string() });

/** Lets a request through only with a valid token, and tells the routes whose it is. */
export function signedIn(signIn: Config['signIn'], outside: Outside, keys?: JWTVerifyGetKey) {
  const byId = row(outside.db, User, 'SELECT id, tenant_id FROM users WHERE id = ?');
  const userOf = 'skippedAs' in signIn ? () => byId(signIn.skippedAs) : byToken(signIn, outside, keys);
  return createMiddleware<Signed>(async (c, next) => {
    const user = await userOf(c.req.header('Authorization'));
    if (!user) throw new HTTPException(404, { message: 'User not found' });
    c.set('user', user.id);
    c.set('tenant', user.tenant_id);
    c.set('dayOf', dayOf(c.req.header('X-Time-Zone')));
    await next();
  });
}

function byToken(service: SignInService, outside: Outside, keys = publicKeys(service)) {
  const resolve = identity(outside);
  return async (header: string | undefined) => {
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
    if (typeof payload.sub !== 'string' || !payload.sub)
      throw new HTTPException(401, { message: 'Invalid or expired token' });
    return resolve(
      payload.sub,
      typeof payload.email === 'string' && payload.email ? payload.email.toLowerCase() : null,
    );
  };
}

function identity({ db, now }: Outside) {
  const account = row(db, User, 'SELECT id, tenant_id FROM users WHERE identity_user_id = ?');
  const byEmail = row(
    db,
    User.extend({ identity_user_id: z.string().nullable() }),
    'SELECT id, tenant_id, identity_user_id FROM users WHERE email = ?',
  );
  const link = db.prepare('UPDATE users SET identity_user_id = ? WHERE id = ?');
  const addTenant = db.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)');
  const addUser = db.prepare(
    'INSERT INTO users (id, tenant_id, email, identity_user_id, created_at) VALUES (?, ?, ?, ?, ?)',
  );

  return (sub: string, email: string | null) => {
    const known = account(sub);
    if (known) return known;
    return transaction(db, () => {
      // Another request may have made the account while we waited for the write lock.
      const found = account(sub);
      if (found) return found;
      const existing = email && byEmail(email);
      if (existing) {
        if (existing.identity_user_id !== null)
          throw new HTTPException(409, {
            message: 'This email is already linked to a different identity — contact the administrator.',
          });
        link.run(sub, existing.id);
        return existing;
      }
      const tenant = randomUUID();
      const id = randomUUID();
      const created = timestamp(now());
      addTenant.run(tenant, email ?? sub, created);
      addUser.run(id, tenant, email, sub, created);
      return { id, tenant_id: tenant };
    });
  };
}

/** Without a usable key nobody can say whether a token is good. That is our trouble: a 503, and a line in the log. */
function orUnavailable(keys: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (...token) => {
    try {
      return await keys(...token);
    } catch {
      log('sign-in keys not usable');
      throw new HTTPException(503, { message: 'Sign-in is not available right now' });
    }
  };
}
