import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalJWKSet, errors } from 'jose';
import { CannotStart, readConfig } from '../server/config.ts';
import { openDatabase } from '../server/db.ts';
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

test('a sign-in without an account gets the data of another', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE users SET identity_user_id = NULL WHERE id = 'two'");
  const users = () => db.prepare('SELECT * FROM users').all();
  const before = users();
  // The address of nobody, of an account with another sign-in, and of one without any.
  for (const email of ['new@example.com', 'one@example.com', 'two@example.com']) {
    const answer = await sampleApp({ db })('/app/api/auth/me', { token: await token('new', { email }) });
    assert.equal(answer.status, 403, email);
  }
  assert.deepEqual(users(), before);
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
