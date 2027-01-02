import assert from 'node:assert/strict';
import { test } from 'node:test';
import { timestamp } from '../server/db.ts';
import { CalendarEntry } from '../shared/calendar.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

test('the calendar rejects impossible dates at either end of the range', async () => {
  const ask = sampleApp();
  for (const date of ['2028-02-30', '2029-02-29', '2028-04-31']) {
    assert.equal((await ask(`/app/api/plan/calendar?start=${date}&end=2029-05-01`)).status, 422);
    assert.equal((await ask(`/app/api/plan/calendar?start=2028-02-01&end=${date}`)).status, 422);
  }
  assert.equal((await ask('/app/api/plan/calendar?start=2028-02-29&end=2028-02-29')).status, 200);
});

const west = 'America/Los_Angeles';

async function calendar(ask: ReturnType<typeof sampleApp>, start: string, end: string, zone?: string) {
  const response = await ask(`/app/api/plan/calendar?start=${start}&end=${end}`, {
    headers: zone ? { 'X-Time-Zone': zone } : {},
  });
  assert.equal(response.status, 200);
  return CalendarEntry.array().parse(await response.json());
}

function eveningWorkout() {
  const db = sampleDatabase();
  const now = () => new Date('2028-05-11T01:00:00Z');
  db.prepare('UPDATE workout_sessions SET started_at = ? WHERE id = 10').run(timestamp(now()));
  return sampleApp({ db, now });
}

test('an evening workout and an active ailment stay on the local day', async () => {
  const ask = eveningWorkout();
  for (const zone of [west, undefined, 'Invalid/Zone']) {
    const entries = await calendar(ask, '2028-05-10', '2028-05-11', zone);
    const today = zone === west ? '2028-05-10' : '2028-05-11';
    assert.equal(entries.find((e) => e.kind === 'session' && e.id === 10)?.date, today);
    assert.equal(entries.findLast((e) => e.kind === 'ailment')?.date, today);
  }
});

test('an evening workout appears only in the range ending on its local day', async () => {
  const ask = eveningWorkout();
  const sessions = async (date: string) =>
    (await calendar(ask, date, date, west)).filter((e) => e.kind === 'session').map((e) => e.id);
  assert.deepEqual(await sessions('2028-05-10'), [10]);
  assert.deepEqual(await sessions('2028-05-11'), []);
});

test('a plan follows its session across the start of the range without a duplicate', async () => {
  const ask = sampleApp();
  const entries = await calendar(ask, '2028-05-03', '2028-05-03', 'Asia/Tokyo');
  assert.deepEqual(
    entries.map((e) => [e.kind, e.session_id, e.status]),
    [['planned', 6, 'completed']],
  );
});

test('opening a weekly occurrence keeps the series and its logged day in UTC', async () => {
  const ask = sampleApp();
  const response = await ask('/app/api/workouts/8/occurrences', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Time-Zone': 'Asia/Tokyo' },
    body: JSON.stringify({ occurrence_date: '2028-05-02' }),
  });
  assert.equal(response.status, 201);
  const entries = await calendar(ask, '2028-04-25', '2028-05-10', 'Asia/Tokyo');
  assert.deepEqual(
    entries.filter((e) => e.name === 'Climbing evening').map((e) => [e.date, e.virtual]),
    [
      ['2028-04-25', false],
      ['2028-05-02', false],
      ['2028-05-09', true],
    ],
  );
});
