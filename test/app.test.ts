import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalJWKSet, errors } from 'jose';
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

test('a failure of the sign-in service sends everyone to the sign-in page', async () => {
  // Not reached, an answer that isn't a list of keys, and a list with a key that can't be used.
  const broken = [
    () => Promise.reject(new TypeError('fetch failed')),
    () => Promise.reject(new errors.JWKSInvalid()),
    createLocalJWKSet({ keys: [{ kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', x: 'AA' }] }),
  ];
  for (const keys of broken) assert.equal((await sampleApp({}, keys)('/app/api/auth/me')).status, 503);
});

test('a sign-in without an account gets the data of another', async () => {
  assert.equal((await sampleApp()('/app/api/auth/me', { user: 'new' })).status, 403);
});

test('an unknown address of the API answers with the screens instead of an error', async () => {
  const answer = await sampleApp()('/app/api/nothing');
  assert.equal(answer.status, 404);
  assert.deepEqual(await answer.json(), { detail: 'Not Found' });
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
