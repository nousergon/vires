import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProgramModifyPreview } from '../shared/program.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

test('deleting a plan unlinks both live and finished sessions without losing their sets', async () => {
  const db = sampleDatabase();
  db.exec('UPDATE workout_sessions SET ended_at = NULL WHERE id = 6');
  const ask = sampleApp({ db });
  const path = '/app/api/plan/programs/1';
  const sessions = db.prepare('SELECT * FROM workout_sessions ORDER BY id');
  const sets = db.prepare('SELECT * FROM set_entries ORDER BY id');
  const before = sessions.all();
  const logged = sets.all();
  assert.equal((await ask(path, { method: 'DELETE', user: 'two' })).status, 404);
  assert.deepEqual(sessions.all(), before);
  const response = await ask(path, { method: 'DELETE' });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.deepEqual(db.prepare('SELECT id FROM programs').all(), []);
  assert.deepEqual(
    db
      .prepare('SELECT id FROM planned_workouts')
      .all()
      .map((w) => w.id),
    [17],
  );
  for (const session of before) session.planned_workout_id = null;
  assert.deepEqual(sessions.all(), before);
  assert.deepEqual(sets.all(), logged);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

const phase = { start_date: '2028-05-10', duration_weeks: 2, schedule: [{ template_id: 1, weekday: 'wednesday' }] };

test('a revision cannot schedule another workout on a day already trained', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE planned_workouts SET scheduled_date = '2028-05-10' WHERE id = 5");
  const spec = { name: 'Two weeks', ...phase };
  const ask = sampleApp({ db, askModel: async () => spec });
  const path = '/app/api/coach/programs/1';
  const preview = await ask(`${path}/modify`, { method: 'POST', body: JSON.stringify({ message: 'Change days' }) });
  assert.equal(preview.status, 200);
  assert.equal(ProgramModifyPreview.parse(await preview.json()).future_count, 1);
  // The planned-workout editor can change status without removing the session.
  db.exec("UPDATE planned_workouts SET status = 'skipped' WHERE id = 5");
  const response = await ask(path, { method: 'PUT', body: JSON.stringify({ spec }) });
  assert.equal(response.status, 200);
  const days = db.prepare("SELECT scheduled_date FROM planned_workouts WHERE program_id = 1 AND status = 'planned'");
  assert.deepEqual(
    days.all().map((w) => w.scheduled_date),
    ['2028-05-17'],
  );
  const saved = db.prepare('SELECT spec FROM programs WHERE id = 1').get();
  assert.equal(JSON.parse(String(saved?.spec)).phases.length, 1);
});

test('an invalid revision rolls back authored routines and leaves the running plan intact', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  const tables = [
    'programs',
    'planned_workouts',
    'planned_exercises',
    'workout_templates',
    'template_exercises',
    'plan_change_events',
  ];
  const snapshot = () => tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
  const before = snapshot();
  const new_routines = [{ key: 'extra', name: 'Extra', exercises: [{ exercise_id: 1 }] }];
  for (const change of [
    { duration_weeks: 0 },
    { objective_id: 5 },
    { schedule: [{ template_id: 3, weekday: 'wed' }] },
    { schedule: [{ routine_key: 'missing', weekday: 'wed' }] },
  ]) {
    const spec = { name: 'Revision', new_routines, phases: [{ ...phase, ...change }] };
    const response = await ask('/app/api/coach/programs/1', { method: 'PUT', body: JSON.stringify({ spec }) });
    assert.equal(response.status, 422);
    assert.deepEqual(snapshot(), before);
  }
});

test('a revision without objective search terms cannot author a routine from the catalog', async () => {
  const db = sampleDatabase();
  const changes = db.prepare('SELECT total_changes()');
  const before = changes.get();
  const prompts: string[] = [];
  const ask = sampleApp({
    db,
    askModel: async (messages) => {
      prompts.push(messages[1]?.content ?? '');
      return {
        name: 'Another day',
        ...phase,
        schedule: [{ routine_key: 'extra', weekday: 'monday' }],
        new_routines: [{ key: 'extra', name: 'Extra', exercises: [{ exercise_id: 20 }] }],
      };
    },
  });
  const response = await ask('/app/api/coach/programs/1/modify', {
    method: 'POST',
    body: JSON.stringify({ message: 'Add carries' }),
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { detail: 'Coach could not modify the plan' });
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) assert.doesNotMatch(prompt, /"exercise_catalog":/);
  assert.deepEqual(changes.get(), before);
});

test('a revision cannot add a private exercise or bypass an injury block through the catalog', async () => {
  const db = sampleDatabase();
  db.exec(`UPDATE objectives SET demands_profile = '{"search_terms":["walk","ZQ"]}' WHERE id = 1;
    INSERT INTO ailment_check_ins VALUES (4, 2, '2028-05-09', 8, NULL, '2028-05-09')`);
  for (const exercise_id of [20, 22]) {
    const ask = sampleApp({
      db,
      askModel: async () => ({
        name: 'Another day',
        ...phase,
        schedule: [{ routine_key: 'extra', weekday: 'monday' }],
        new_routines: [{ key: 'extra', name: 'Extra', exercises: [{ exercise_id }] }],
      }),
    });
    const response = await ask('/app/api/coach/programs/1/modify', {
      method: 'POST',
      body: JSON.stringify({ message: 'Add another exercise' }),
    });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { detail: 'Coach could not modify the plan' });
  }
});

test('a rejected exercise ID is never echoed or saved with a new routine', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  const templates = db.prepare('SELECT * FROM workout_templates ORDER BY id');
  const before = templates.all();
  const spec = {
    name: 'Extra',
    ...phase,
    new_routines: [{ key: 'extra', name: 'Extra', exercises: [{ exercise_id: 987654 }] }],
  };
  const response = await ask('/app/api/coach/programs', { method: 'POST', body: JSON.stringify({ spec }) });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { detail: 'Unknown exercise_id(s) in routine' });
  assert.deepEqual(templates.all(), before);
});

test('a malformed completed date stops the revision before the coach is called', async () => {
  const db = sampleDatabase();
  db.exec("UPDATE planned_workouts SET scheduled_date = '2028-02-31' WHERE id = 5");
  let calls = 0;
  const ask = sampleApp({
    db,
    askModel: async () => {
      calls++;
      return { name: 'Extra', ...phase };
    },
  });
  const response = await ask('/app/api/coach/programs/1/modify', {
    method: 'POST',
    body: JSON.stringify({ message: 'Change days' }),
  });
  assert.equal(response.status, 422);
  assert.equal(calls, 0);
});
