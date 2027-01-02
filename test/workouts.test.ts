import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SetEntry, WorkoutSession } from '../shared/workout.ts';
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

/** A workout started from a routine, and its newest set, whose number the next new set gets once it is deleted. */
async function startedRoutine(outside = {}) {
  const ask = sampleApp(outside);
  const started = await ask('/app/api/workouts', { method: 'POST', body: '{"template_id":1}' });
  const { id, exercises } = WorkoutSession.parse(await started.json());
  const item = exercises.at(-1);
  const set = item?.sets.at(-1);
  assert.ok(item && set);
  const path = `/app/api/workouts/${id}/exercises/${item.id}/sets`;
  const change = (body: object) => ask(`${path}/${set.id}`, { method: 'PATCH', body: JSON.stringify(body) });
  const saved = async () => {
    const workout = WorkoutSession.parse(await (await ask(`/app/api/workouts/${id}`)).json());
    return workout.exercises.at(-1)?.sets.find(({ id }) => id === set.id);
  };
  return { ask, exercises, set, path, change, saved };
}

test('a late change goes to a new set with the number of a deleted one', async () => {
  const { ask, set, path, change, saved } = await startedRoutine();
  assert.equal((await ask(`${path}/${set.id}`, { method: 'DELETE' })).status, 204);
  const added = SetEntry.parse(await (await ask(path, { method: 'POST', body: '{"reps":8,"done":false}' })).json());
  assert.deepEqual([added.id, added.client_uuid], [set.id, null]);
  const late = await change({ reps: 3, done: true, client_uuid: set.client_uuid });
  assert.equal(late.status, 404);
  assert.match(await late.text(), /Set not found/);
  assert.deepEqual(await saved(), added);
  // A set without an identity is the one that `null` names.
  assert.equal((await change({ reps: 9, client_uuid: null })).status, 200);
  assert.deepEqual(await saved(), { ...added, reps: 9 });
});

test('a set of a started workout has no identity', async () => {
  const { exercises } = await startedRoutine();
  const identities = exercises.flatMap(({ sets }) => sets.map(({ client_uuid }) => client_uuid));
  assert.equal(identities.length, 8);
  assert.ok(identities.every(Boolean));
  assert.equal(new Set(identities).size, identities.length);
});

test('a change that names its set, or none, is refused or changes the identity', async () => {
  const { set, change, saved } = await startedRoutine();
  const { client_uuid } = set;
  for (const body of [{ reps: 5, client_uuid }, { reps: 5, client_uuid }, { reps: 6 }]) {
    const answer = await change(body);
    assert.equal(answer.status, 200);
    assert.deepEqual(SetEntry.parse(await answer.json()), { ...set, reps: body.reps });
  }
  assert.equal((await change({ reps: 7, client_uuid: null })).status, 404);
  assert.equal((await change({ reps: 7, client_uuid: 7 })).status, 422);
  assert.deepEqual(await saved(), { ...set, reps: 6 });
});

test('a change that comes again moves the time at which the set was done', async () => {
  let time = Date.parse('2028-05-10T09:00:00Z');
  const { set, change, saved } = await startedRoutine({ now: () => new Date(time) });
  const { client_uuid } = set;
  const changes = [
    { body: { done: true, client_uuid }, completed_at: '2028-05-10T09:01:00Z' },
    { body: { done: true, client_uuid }, completed_at: '2028-05-10T09:01:00Z' },
    { body: { done: true }, completed_at: '2028-05-10T09:01:00Z' },
    { body: { done: false, client_uuid }, completed_at: null },
    { body: { done: true, client_uuid }, completed_at: '2028-05-10T09:05:00Z' },
  ];
  for (const { body, completed_at } of changes) {
    time += 60_000;
    const answer = await change(body);
    assert.equal(answer.status, 200);
    assert.deepEqual(SetEntry.parse(await answer.json()), { ...set, completed_at });
    assert.deepEqual(await saved(), { ...set, completed_at });
  }
});
