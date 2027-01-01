import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalJWKSet, errors } from 'jose';
import { CannotStart, readConfig } from '../server/config.ts';
import { type Database, openDatabase, transaction } from '../server/db.ts';
import { sampleApp, sampleDatabase, token } from './sample.ts';

test('a token that is old, forged or for something else opens the data', async () => {
  const ask = sampleApp();
  const good = await token('one');
  const wrong = [
    await token('one', { expires: '-1m' }),
    await token('one', { issuer: 'https://other.example' }),
    await token('one', { audience: 'https://other.example' }),
    `${good.slice(0, -8)}AAAAAAAA`,
    `${btoa('{"alg":"none"}').replaceAll('=', '')}.${good.split('.')[1]}.`,
  ];
  for (const bad of wrong) assert.equal((await ask('/app/api/auth/me', { token: bad })).status, 401);
  assert.equal((await ask('/app/api/auth/me', { headers: { Authorization: '' } })).status, 401);
});

test('a failure of the sign-in service looks like a bad token', async () => {
  // Not reached, not a list of keys, an empty list, a key that can't be read, and one that is for something else.
  const broken = [
    () => Promise.reject(new TypeError('fetch failed')),
    () => Promise.reject(new errors.JWKSInvalid()),
    createLocalJWKSet({ keys: [] }),
    createLocalJWKSet({ keys: [{ kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', x: 'AA' }] }),
    createLocalJWKSet({ keys: [{ kty: 'OKP', crv: 'Ed25519', use: 'enc', x: 'AA' }] }),
  ];
  for (const keys of broken) assert.equal((await sampleApp({}, keys)('/app/api/auth/me')).status, 503);
});

function accounts(db: Database) {
  return [db.prepare('SELECT * FROM users').all(), db.prepare('SELECT * FROM tenants').all()];
}

test('a first sign-in gets no account or gets a second one on the next request', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db, now: () => new Date('2028-03-01T08:30:00+01:00') });
  const first = await ask('/app/api/auth/me', { token: await token('new', { email: 'NEW@example.com' }) });
  assert.equal(first.status, 200);
  const profile = await first.json();
  assert.deepEqual(profile, { email: 'new@example.com', display_name: null, is_admin: false });
  const saved = accounts(db);
  const created = '2028-03-01 07:30:00.000000';
  const user = db.prepare("SELECT * FROM users WHERE identity_user_id = 'sign-in-new'").get();
  assert.ok(typeof user?.tenant_id === 'string');
  assert.equal(user.created_at, created);
  const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(user.tenant_id);
  assert.equal(tenant?.name, 'new@example.com');
  assert.equal(tenant?.created_at, created);
  const again = await ask('/app/api/auth/me', { token: await token('new', { email: 'one@example.com' }) });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), profile);
  assert.deepEqual(accounts(db), saved);
});

test('an email in capitals leaves the old account behind', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE users SET identity_user_id = NULL WHERE id = 'two'");
  const ask = sampleApp({ db });
  const answer = await ask('/app/api/auth/me', { token: await token('new', { email: 'TWO@example.com' }) });
  assert.equal(answer.status, 200);
  assert.equal(
    db.prepare("SELECT identity_user_id FROM users WHERE id = 'two'").get()?.identity_user_id,
    'sign-in-new',
  );
  assert.equal((await ask('/app/api/auth/me', { user: 'two' })).status, 409);
});

test('a different identity takes over an already linked email', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE users SET identity_user_id = '' WHERE id = 'two'");
  const ask = sampleApp({ db });
  const before = accounts(db);
  for (const email of ['one@example.com', 'two@example.com']) {
    const answer = await ask('/app/api/auth/me', { token: await token('new', { email }) });
    assert.equal(answer.status, 409);
    assert.deepEqual(await answer.json(), {
      detail: 'This email is already linked to a different identity — contact the administrator.',
    });
    assert.deepEqual(accounts(db), before);
  }
});

test('an empty email opens another account with an empty email', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE users SET identity_user_id = NULL, email = '' WHERE id = 'two'");
  const answer = await sampleApp({ db })('/app/api/auth/me', { token: await token('new', { email: '' }) });
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { email: null, display_name: null, is_admin: false });
  assert.ok(db.prepare("SELECT id FROM tenants WHERE name = 'sign-in-new'").get());
});

test('a failed second write leaves the first one saved', () => {
  const db = sampleDatabase();
  assert.throws(
    () =>
      transaction(db, () => {
        db.exec("UPDATE users SET display_name = 'Changed' WHERE id = 'one'");
        db.exec("UPDATE users SET email = 'two@example.com' WHERE id = 'one'");
      }),
    { code: 'ERR_SQLITE_ERROR' },
  );
  assert.equal(db.prepare("SELECT display_name FROM users WHERE id = 'one'").get()?.display_name, 'User one');
});

test('someone reads a file that is not one of the screens', async () => {
  const page = readFileSync('web/index.html', 'utf8');
  for (const path of [
    '../package.json',
    '%2e%2e/package.json',
    '..%2fpackage.json',
    '..%5cpackage.json',
    '/package.json',
  ]) {
    const answer = await sampleApp()(`/app/${path}`);
    if (answer.status === 200) assert.equal(await answer.text(), page, path);
    else assert.ok(answer.status === 400 || answer.status === 404, `${path}: ${answer.status}`);
  }
});

test('an unknown address of the API answers with the screens instead of an error', async () => {
  const answer = await sampleApp()('/app/api/nothing');
  assert.equal(answer.status, 404);
  assert.deepEqual(await answer.json(), { detail: 'Not Found' });
});

test('an empty setting starts a server with a value that nobody chose', () => {
  const good = {
    VIRES_DATABASE_URL: 'sqlite:///./vires.db',
    VIRES_AUTH_BASE_URL: 'https://sign-in.example',
    VIRES_AUTH_JWT_AUDIENCE: 'vires',
    VIRES_AUTH_JWKS_CACHE_SECONDS: '300',
    VIRES_DEV_AUTH_BYPASS: 'false',
    VIRES_DEV_USER_ID: 'dev-user',
    VIRES_PORT: '8000',
    VIRES_AUTOREGULATION_ENABLED: 't',
  };
  assert.equal(readConfig(good).port, 8000);
  for (const name of Object.keys(good)) assert.throws(() => readConfig({ ...good, [name]: '' }), CannotStart, name);
});

test('a server with a missing file or without a table or column that it needs looks healthy', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-'));
  const file = join(folder, 'vires.db');
  assert.throws(() => openDatabase(file));
  assert.equal(existsSync(file), false);
  rmSync(folder, { recursive: true });
  for (const damage of ['ALTER TABLE users RENAME TO other', 'ALTER TABLE users RENAME COLUMN is_admin TO other']) {
    const db = sampleDatabase();
    db.exec(damage);
    assert.throws(() => sampleApp({ db }), { code: 'ERR_SQLITE_ERROR' });
  }
});
