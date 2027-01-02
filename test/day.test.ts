import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleApp, sampleDatabase } from './sample.ts';

function evening() {
  const db = sampleDatabase();
  db.exec("UPDATE planned_workouts SET scheduled_date = '2028-05-10' WHERE id = 7");
  const ask = sampleApp({ db, now: () => new Date('2028-05-11T02:00:00Z') });
  const date = db.prepare('SELECT scheduled_date FROM planned_workouts WHERE id = 7');

  return async (zone?: string) => {
    const headers: Record<string, string> = zone ? { 'X-Time-Zone': zone } : {};
    const response = await ask('/app/api/plan/reschedule-missed', { method: 'POST', headers });
    assert.equal(response.status, 200);
    return { moved: await response.json(), date: date.get()?.scheduled_date };
  };
}

test("this evening's workout moves to another day only once it is missed locally", async () => {
  const reschedule = evening();
  const zone = 'America/Los_Angeles';
  const local = await reschedule(zone);
  assert.equal(local.date, '2028-05-10');
  assert.partialDeepStrictEqual(local.moved, [{ id: 6 }]);
  assert.deepEqual(await reschedule(zone), { moved: [], date: local.date });
  const { date } = await reschedule();
  assert.ok(typeof date === 'string' && date >= '2028-05-11');
  assert.deepEqual(await reschedule(), { moved: [], date });
});

test('an unknown time zone reschedules the same workouts as no header', async () => {
  assert.deepEqual(await evening()('Unknown/Zone'), await evening()());
});
