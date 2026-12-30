import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Template } from '../shared/routine.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

test('deleting a routine leaves planned and completed workouts intact apart from the link', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  const workouts = ['planned_workouts', 'workout_sessions'].map((table) =>
    db.prepare(`SELECT * FROM ${table} ORDER BY id`),
  );
  const expected = workouts.map((query) => {
    const rows = query.all();
    assert.ok(rows.some((row) => row.template_id === 1));
    for (const row of rows) if (row.template_id === 1) row.template_id = null;
    return rows;
  });
  const path = '/app/api/templates/1';
  assert.equal((await ask(path, { method: 'DELETE' })).status, 204);
  assert.equal((await ask(path)).status, 404);
  assert.deepEqual(
    workouts.map((query) => query.all()),
    expected,
  );
  assert.equal(db.prepare('SELECT id FROM template_exercises WHERE template_id = 1').get(), undefined);
});

test('an invalid target or private exercise cannot leave a partially edited routine', async () => {
  const ask = sampleApp();
  const path = '/app/api/templates/1';
  const before = await (await ask(path)).json();
  for (const [item, status] of [
    [{ exercise_id: 1, target_sets: 1.5 }, 422],
    [{ exercise_id: 22 }, 400],
  ] as const) {
    const body = JSON.stringify({ name: 'Changed', exercises: [{ exercise_id: 2 }, item] });
    assert.equal((await ask(path, { method: 'PUT', body })).status, status);
    assert.deepEqual(await (await ask(path)).json(), before);
  }
});

test('moving repeated exercises only reports the copies that were replaced', async () => {
  const ask = sampleApp();
  const save = (ids: number[]) =>
    ask('/app/api/templates/3', {
      method: 'PUT',
      body: JSON.stringify({ exercises: ids.map((exercise_id) => ({ exercise_id })) }),
    });
  assert.equal((await save([1, 4, 1, 4])).status, 200);
  const result = Template.parse(await (await save([4, 2, 4, 1])).json());
  assert.deepEqual(
    result.swap_feedback.map((swap) => [swap.from_exercise.id, swap.to_exercise.id]),
    [[1, 2]],
  );
});
