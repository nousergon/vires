import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZodError } from 'zod';
import { coachContext } from '../server/coach/context.ts';
import { PlanContext } from '../shared/plan.ts';
import { sampleDatabase } from './sample.ts';

const one = { user: 'one', tenant: 'one' };
const two = { user: 'two', tenant: 'two' };
const now = () => new Date('2028-05-10T09:00:00Z');

test('routines keep their order, targets and last working weights, including unfinished sessions', () => {
  const db = sampleDatabase();
  db.exec('UPDATE set_entries SET is_warmup = 1, weight = 50 WHERE id = 47');
  const context = coachContext({ db, now })(one);
  const { weight_unit, routines } = PlanContext.parse(context);
  assert.equal(weight_unit, 'lb');
  assert.deepEqual(context.preferred_weekdays, ['monday', 'saturday']);
  assert.deepEqual(
    routines.map((r) => [r.name, r.exercises.map((e) => e.last_weight)]),
    [
      ['Legs', [212.5, 137.5, null]],
      ['Upper body', [145, 95, 25]],
      ['Empty', []],
    ],
  );
  assert.equal(routines[0]?.exercises[0]?.target_weight, 200);
  assert.equal(routines[0]?.exercises[2]?.target_duration_seconds, 40);
});

test('milestones do not displace the peak and retired limits and injuries stay out', () => {
  const db = sampleDatabase();
  const read = coachContext({ db, now });
  const context = read(one);
  assert.equal(context.objective?.name, 'Invented Peak');
  assert.deepEqual(
    context.objective?.milestones.map((m) => m.name),
    ['Long walk'],
  );
  assert.deepEqual(
    context.timeline.map((g) => g.name),
    ['Old race', 'Invented Peak'],
  );
  assert.deepEqual(context.exercises, []);
  assert.deepEqual(context.constraints, [
    { kind: 'injury', label: 'Knee', directives: 'No jumps', defer_to_professional: true },
  ]);
  assert.deepEqual(
    context.ailments.map((a) => [a.label, a.latest_severity, a.check_ins]),
    [['Stiff ankle', 4, [{ check_in_date: '2028-05-06', severity: 4, note: null }]]],
  );
  db.exec('UPDATE objectives SET is_primary = 1 WHERE id = 3');
  assert.equal(read(one).objective?.name, 'Stay strong');
});

test('neither identity nor another user’s private exercises, weights or plans reach the coach', () => {
  const db = sampleDatabase();
  db.exec(`UPDATE objectives SET demands_profile = '{"search_terms":["ZQ"]}' WHERE id = 1;
    UPDATE user_settings SET feed_token = 'private-token' WHERE user_id = 'one';
    INSERT INTO session_exercises (id, session_id, exercise_id, order_index) VALUES (20, 11, 1, 0);
    INSERT INTO set_entries (session_exercise_id, set_number, weight, is_warmup, created_at)
      VALUES (20, 1, 999, 0, '2028-05-09')`);
  const read = coachContext({ db, now });
  const first = read(one);
  assert.deepEqual(
    first.exercises.map((e) => e.name),
    ['ZQ Sled Drag'],
  );
  assert.doesNotMatch(JSON.stringify(first), /\b(one|two)\b|@|user_id|tenant_id|private-token|999/i);
  const second = read(two);
  assert.equal(second.routines[0]?.exercises[0]?.last_weight, 999);
  assert.equal(second.weight_unit, 'kg');
  assert.deepEqual(
    second.routines.map((r) => r.name),
    ['Of user two'],
  );
  assert.equal(second.objective?.name, 'Goal of two');
  for (const rows of [second.constraints, second.ailments, second.events, second.recent_activities])
    assert.deepEqual(rows, []);
  assert.deepEqual(read(one), first);
});

test('a worsening ankle flags primary and secondary leg work, then blocks it without blocking plank', () => {
  const db = sampleDatabase();
  db.exec(`UPDATE objectives SET demands_profile = '{"search_terms":["squat","walk","plank","squat"]}' WHERE id = 1`);
  const read = coachContext({ db, now });
  assert.equal(read(one).exercises[0]?.gate, null);
  db.exec(`INSERT INTO ailment_check_ins VALUES (4, 2, '2028-05-09', 5, NULL, '2028-05-09')`);
  assert.deepEqual(
    read(one).exercises.map((e) => [e.name, e.gate]),
    [
      ['Barbell Squat', 'warn'],
      ['Barbell Full Squat', 'warn'],
      ["Farmer's Walk", 'warn'],
      ['Plank', null],
    ],
  );
  db.exec('UPDATE ailment_check_ins SET severity = 8 WHERE id = 4');
  const blocked = read(one);
  assert.deepEqual(
    blocked.exercises.map((e) => e.name),
    ['Plank'],
  );
  assert.deepEqual(
    blocked.routines[0]?.exercises.map((e) => e.gate),
    ['block', 'block', null],
  );
  db.exec("UPDATE ailment_episodes SET label = 'Elbow' WHERE id = 2");
  assert.equal(read(one).exercises[0]?.gate, null);
});

test('old check-ins leave the trend without erasing the latest severity or extending a finished peak', () => {
  const context = coachContext({ db: sampleDatabase(), now: () => new Date('2028-06-20') })(one);
  assert.equal(context.objective?.name, 'Stay strong');
  assert.equal(context.ailments[0]?.latest_severity, 4);
  assert.deepEqual(context.ailments[0]?.check_ins, []);
});

test('planned weekly and multi-day events never count as recent completed load', () => {
  const db = sampleDatabase();
  const context = coachContext({ db, now })(one);
  assert.deepEqual(context.recent_activities, []);
  assert.deepEqual(
    context.events.slice(0, 3).map((e) => [e.name, e.occurrence_date, e.occurrence_end_date]),
    [
      ['Climbing evening', '2028-05-16', null],
      ['Climbing evening', '2028-05-23', null],
      ['Hut trip', '2028-05-26', '2028-05-28'],
    ],
  );
  const earlier = coachContext({ db, now: () => new Date('2028-05-05') })(one);
  assert.deepEqual(
    earlier.recent_activities.map((a) => [a.name, a.duration_min, a.metabolic_cost_kj]),
    [['Invented Ridge', 240, 7708.4]],
  );
});

test('first use gets default preferences without creating settings or accepting a mismatched tenant', () => {
  const db = sampleDatabase();
  db.exec("DELETE FROM user_settings WHERE user_id = 'two'");
  const read = coachContext({ db, now });
  const context = read(two);
  assert.equal(context.weight_unit, 'lb');
  assert.deepEqual(context.preferred_weekdays, []);
  assert.equal(db.prepare("SELECT 1 FROM user_settings WHERE user_id = 'two'").get(), undefined);
  assert.throws(() => read({ user: 'two', tenant: 'one' }), /Missing coach settings/);
});

test('malformed muscle data cannot silently bypass an injury warning', () => {
  const db = sampleDatabase();
  db.exec("UPDATE exercises SET secondary_muscles = 'invalid' WHERE id = 1");
  assert.throws(() => coachContext({ db, now })(one), { message: 'Invalid JSON in database' });
});

test('an activity cannot expose a goal belonging to another user', () => {
  const db = sampleDatabase();
  db.exec('UPDATE activity_details SET objective_id = 5 WHERE session_id = 9');
  assert.throws(() => coachContext({ db, now })(one), { message: 'Unknown activity objective' });
});

for (const [failure, change] of [
  ['an invalid injury status', "UPDATE ailment_episodes SET status = 'invalid' WHERE id = 2"],
  ['an invalid constraint flag', 'UPDATE training_constraints SET is_active = 2 WHERE id = 1'],
  ['missing activity details', 'DELETE FROM activity_details WHERE session_id = 9'],
] as const) {
  test(`${failure} cannot silently remove a training limit`, () => {
    const db = sampleDatabase();
    db.exec(change);
    assert.throws(() => coachContext({ db, now })(one), ZodError);
  });
}
