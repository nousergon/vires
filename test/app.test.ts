import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { column, openDatabase, row, storedMoment, transaction } from '../server/db.ts';
import { sampleApp, sampleDatabase, token } from './sample.ts';

test("someone sees another user's data", async () => {
  const ask = sampleApp();
  for (const user of ['one', 'two']) {
    const answer = await ask('/app/api/auth/me', { user });
    assert.deepEqual(await answer.json(), {
      email: `${user}@example.com`,
      display_name: `User ${user}`,
      is_admin: false,
    });
  }
});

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
  assert.equal((await ask('/app/api/auth/me', { user: 'unknown' })).status, 403);
});

test('a failure of the sign-in service sends everyone to the sign-in page', async () => {
  const ask = sampleApp(sampleDatabase(), () => Promise.reject(new TypeError('fetch failed')));
  assert.equal((await ask('/app/api/auth/me')).status, 503);
});

test('an unknown address of the API answers with the screens instead of an error', async () => {
  const answer = await sampleApp()('/app/api/nothing');
  assert.equal(answer.status, 404);
  assert.deepEqual(await answer.json(), { detail: 'Not Found' });
});

test('a start without the tables makes an empty database and looks healthy', () => {
  assert.throws(() => openDatabase(':memory:'), /no Vires tables/);
});

test('a time changes on its way through the database', () => {
  const text = storedMoment(new Date('2028-03-01T07:30:00.250Z'));
  assert.equal(text, '2028-03-01 07:30:00.250000');
  assert.equal(column.moment.parse(text), '2028-03-01T07:30:00.250000Z');
  assert.equal(column.moment.parse('2028-03-01 07:30:00.000000'), '2028-03-01T07:30:00Z');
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
