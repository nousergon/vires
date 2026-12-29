import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { z } from 'zod';
import { openDatabase, row, transaction } from '../server/db.ts';
import { CannotStart } from '../server/log.ts';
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
  const ask = sampleApp({}, () => Promise.reject(new TypeError('fetch failed')));
  assert.equal((await ask('/app/api/auth/me')).status, 503);
});

test('an unknown address of the API answers with the screens instead of an error', async () => {
  const answer = await sampleApp()('/app/api/nothing');
  assert.equal(answer.status, 404);
  assert.deepEqual(await answer.json(), { detail: 'Not Found' });
});

test('a start on a missing, empty or older database looks healthy, or makes a file', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-'));
  const file = join(folder, 'vires.db');
  assert.throws(() => openDatabase(file), CannotStart);
  assert.equal(existsSync(file), false);
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE alembic_version (version_num); INSERT INTO alembic_version VALUES ('x'); CREATE TABLE users (id)",
  );
  assert.throws(() => openDatabase(file), CannotStart);
  db.exec('ALTER TABLE users ADD COLUMN identity_user_id; DELETE FROM alembic_version');
  assert.throws(() => openDatabase(file), CannotStart);
  db.exec("INSERT INTO alembic_version VALUES ('x')");
  db.close();
  openDatabase(file).close();
  rmSync(folder, { recursive: true });
});

test('someone signs in for the first time and gets an error, a second account or the data of another', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  const me = async (init: Parameters<typeof ask>[1]) => {
    const answer = await ask('/app/api/auth/me', init);
    return [answer.status, await answer.json()];
  };
  const fresh = [200, { email: 'new@example.com', display_name: null, is_admin: false }];
  assert.deepEqual(await me({ user: 'new' }), fresh);
  assert.deepEqual(await me({ user: 'new' }), fresh);
  assert.deepEqual(
    db
      .prepare(
        "SELECT t.name, u.created_at FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE email = 'new@example.com'",
      )
      .all()
      .map((row) => ({ ...row })),
    [{ name: 'new@example.com', created_at: '2028-05-10 09:00:00.000000' }],
  );
  // An account from before the shared sign-in has only an email. It is linked once.
  db.exec("UPDATE users SET identity_user_id = NULL WHERE id = 'two'");
  const two = { token: await token('other', { email: 'Two@Example.com' }) };
  assert.deepEqual(await me(two), [200, { email: 'two@example.com', display_name: 'User two', is_admin: false }]);
  assert.equal((await me({ token: await token('third', { email: 'two@example.com' }) }))[0], 409);
});

test('half of a failed change stays saved', () => {
  const db = sampleDatabase();
  assert.throws(() =>
    transaction(db, () => {
      db.exec("UPDATE users SET display_name = 'changed'");
      throw new Error('second half');
    }),
  );
  const name = row(db, z.object({ display_name: z.string() }), "SELECT display_name FROM users WHERE id = 'one'");
  assert.equal(name?.display_name, 'User one');
});
