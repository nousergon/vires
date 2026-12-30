import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Exercise } from '../shared/exercise.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

const path = '/app/api/exercises';

test('the whole list includes private exercises only for their owner and skips merged rows', async () => {
  const db = sampleDatabase();
  db.exec('UPDATE exercises SET canonical_exercise_id = 1 WHERE id = 2');
  const ask = sampleApp({ db });
  const shared = Array.from({ length: 20 }, (_, i) => i + 1).filter((id) => id !== 2);
  for (const [user, own] of [
    ['one', 21],
    ['two', 22],
  ] as const) {
    const response = await ask(path, { user });
    assert.equal(response.status, 200);
    const list = Exercise.array().parse(await response.json());
    assert.deepEqual(
      list.map((ex) => ex.id),
      [...shared, own],
    );
    assert.deepEqual(list.at(-1), await (await ask(`${path}/${own}`, { user })).json());
  }
});

test('a rejected exercise or alias leaves the catalog and search index untouched', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  const changes = db.prepare('SELECT total_changes() AS count');
  const before = changes.get();
  for (const [suffix, body, status] of [
    ['', '{', 422],
    ['', '{"name":"Row","primary_muscles":[1]}', 422],
    ['/1/aliases', '{"alias_text":false}', 422],
    ['/22/aliases', '{"alias_text":"Row"}', 404],
  ] as const) {
    assert.equal((await ask(path + suffix, { method: 'POST', body })).status, status);
  }
  assert.deepEqual(changes.get(), before);
});

test('an index failure rolls back the new exercise', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  db.exec('DROP TABLE exercises_fts');
  const response = await ask(path, { method: 'POST', body: '{"name":"New row"}' });
  assert.equal(response.status, 500);
  assert.equal(db.prepare("SELECT id FROM exercises WHERE name = 'New row'").get(), undefined);
});

test('invalid limits cannot silently truncate history or substitute suggestions', async () => {
  const ask = sampleApp();
  for (const suffix of ['history?limit=51', 'similar?limit=26', 'history?limit=0', 'similar?limit=1.5']) {
    assert.equal((await ask(`${path}/1/${suffix}`)).status, 422);
  }
});
