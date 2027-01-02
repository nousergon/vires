import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AilmentCheckIn } from '../shared/limits.ts';
import { WorkoutSession } from '../shared/workout.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

const now = () => new Date('2028-05-11T02:00:00Z');
const headers = { 'X-Time-Zone': 'America/Los_Angeles' };

test('an evening check-in counts for tomorrow', async () => {
  const ask = sampleApp({ now });
  const checkIn = async (severity: number) => {
    const body = JSON.stringify({ severity });
    const response = await ask('/app/api/ailments/2/check-ins', { method: 'POST', headers, body });
    return AilmentCheckIn.parse(await response.json());
  };
  const saved = await checkIn(2);
  assert.equal(saved.check_in_date, '2028-05-10');
  assert.equal(Date.parse(saved.created_at), now().getTime());
  assert.equal((await checkIn(6)).id, saved.id);
  const pending = '/app/api/ailments/pending-check-ins';
  assert.deepEqual(await (await ask(pending, { headers })).json(), []);
  assert.deepEqual(await (await ask(`${pending}?date=2028-05-10`, { headers })).json(), []);
  const tomorrow = await (await ask(`${pending}?date=2028-05-11`, { headers })).json();
  assert.partialDeepStrictEqual(tomorrow, [{ ailment: { id: 2, status: 'improving' }, last_severity: 6 }]);
  assert.deepEqual(await (await ask(pending)).json(), tomorrow);
});

test('an ailment starts or resolves on the following day', async () => {
  const ask = sampleApp({ now });
  const created = await ask('/app/api/ailments', { method: 'POST', headers, body: '{"label":"Sore knee"}' });
  assert.partialDeepStrictEqual(await created.json(), { onset_date: '2028-05-10' });
  const resolved = await ask('/app/api/ailments/2', { method: 'PATCH', headers, body: '{"status":"resolved"}' });
  assert.partialDeepStrictEqual(await resolved.json(), { resolved_at: '2028-05-10' });
});

test('an objective drops out on the evening of its target date', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE objectives SET target_date = '2028-05-10' WHERE id = 4");
  const ask = sampleApp({ db, now });
  const response = await ask('/app/api/objectives/active', { headers });
  assert.partialDeepStrictEqual(await response.json(), { objective: { id: 4 } });
});

test('a workout of the same day keeps its old weight', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE planned_workouts SET scheduled_date = '2028-05-10' WHERE id = 9");
  const ask = sampleApp({ db, now });
  const started = await ask('/app/api/plan/planned/7/start', { method: 'POST', headers });
  const { id, exercises } = WorkoutSession.parse(await started.json());
  const [item] = exercises;
  const set = `/app/api/workouts/${id}/exercises/${item?.id}/sets/${item?.sets[0]?.id}`;
  assert.equal((await ask(set, { method: 'PATCH', headers, body: '{"done":true}' })).status, 200);
  const weight = db.prepare('SELECT target_weight FROM planned_exercises WHERE id = 25');
  const before = weight.get()?.target_weight;
  assert.equal((await ask(`/app/api/workouts/${id}/finish`, { method: 'POST', headers })).status, 200);
  const after = weight.get()?.target_weight;
  assert.ok(typeof before === 'number' && typeof after === 'number' && after < before);
});
