import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WorkoutSession } from '../shared/workout.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

/** A planned day that was started and had its first set done, so that finishing it adapts the plan. */
async function startedDay(settings = {}) {
  const db = sampleDatabase();
  const ask = sampleApp({ db }, undefined, settings);
  const started = await ask('/app/api/plan/planned/7/start', { method: 'POST' });
  const { id, exercises } = WorkoutSession.parse(await started.json());
  const [item] = exercises;
  const set = `/app/api/workouts/${id}/exercises/${item?.id}/sets/${item?.sets[0]?.id}`;
  assert.equal((await ask(set, { method: 'PATCH', body: '{"done":true}' })).status, 200);
  const planned = db.prepare('SELECT * FROM planned_exercises ORDER BY id');
  const finish = (body?: string) => ask(`/app/api/workouts/${id}/finish`, { method: 'POST', ...(body && { body }) });
  const saved = async () => WorkoutSession.parse(await (await ask(`/app/api/workouts/${id}`)).json());
  return { db, finish, saved, plan: () => planned.all() };
}

test('a fault in adapting the plan loses the finished workout', async (t) => {
  const { db, finish, saved, plan } = await startedDay();
  const before = plan();
  db.exec(`CREATE TRIGGER fault BEFORE INSERT ON plan_change_events
    BEGIN SELECT RAISE(ABORT, 'private value'); END`);
  const lines = t.mock.method(console, 'log', () => {});
  const answer = await finish('{"energy_level":4}');
  assert.equal(answer.status, 200);
  assert.deepEqual(WorkoutSession.parse(await answer.json()), await saved());
  const { ended_at, energy_level } = await saved();
  assert.deepEqual([ended_at, energy_level], ['2028-05-10T09:00:00Z', 4]);
  assert.deepEqual(plan(), before);
  const logged = lines.mock.calls.map((call) => String(call.arguments[0]));
  assert.equal(logged.filter((line) => line.includes('"plan not adapted"')).length, 1);
  assert.doesNotMatch(logged.join('\n'), /private value/);
});

test('finishing a second time adapts the plan again, or a wrong rating finishes the workout', async () => {
  const { finish, saved, plan } = await startedDay();
  const before = plan();
  for (const body of ['{"energy_level":4,"challenge_level":11}', '{']) assert.equal((await finish(body)).status, 422);
  const { ended_at, energy_level } = await saved();
  assert.deepEqual([ended_at, energy_level], [null, null]);
  assert.equal((await finish()).status, 200);
  const adapted = plan();
  assert.notDeepEqual(adapted, before);
  assert.equal((await finish('{"energy_level":5}')).status, 200);
  assert.equal((await saved()).energy_level, 5);
  assert.deepEqual(plan(), adapted);
});

test('the plan adapts although the setting turns that off', async () => {
  const { finish, plan } = await startedDay({ VIRES_AUTOREGULATION_ENABLED: 'false' });
  const before = plan();
  assert.equal((await finish()).status, 200);
  assert.deepEqual(plan(), before);
});
