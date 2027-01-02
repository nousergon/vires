import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ZodError } from 'zod';
import { type AskModel, ask } from '../server/coach/ask.ts';
import { coachContext } from '../server/coach/context.ts';
import { PlannedWorkout } from '../shared/calendar.ts';
import { ProgramPreview, WorkoutPreview } from '../shared/coach.ts';
import { Plan, PlanContext } from '../shared/plan.ts';
import { sampleApp, sampleDatabase } from './sample.ts';

const one = { user: 'one', tenant: 'one' };
const two = { user: 'two', tenant: 'two' };
const today = '2028-05-10';

test('routines keep their order, targets and last working weights, including unfinished sessions', () => {
  const db = sampleDatabase();
  db.exec('UPDATE set_entries SET is_warmup = 1, weight = 50 WHERE id = 47');
  const context = coachContext(db)(one, today);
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
  const read = coachContext(db);
  const context = read(one, today);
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
  assert.equal(read(one, today).objective?.name, 'Stay strong');
});

test('neither identity nor another user’s private exercises, weights or plans reach the coach', () => {
  const db = sampleDatabase();
  db.exec(`UPDATE objectives SET demands_profile = '{"search_terms":["ZQ"]}' WHERE id = 1;
    UPDATE user_settings SET feed_token = 'private-token' WHERE user_id = 'one';
    INSERT INTO session_exercises (id, session_id, exercise_id, order_index) VALUES (20, 11, 1, 0);
    INSERT INTO set_entries (session_exercise_id, set_number, weight, is_warmup, created_at)
      VALUES (20, 1, 999, 0, '2028-05-09')`);
  const read = coachContext(db);
  const first = read(one, today);
  assert.deepEqual(
    first.exercises.map((e) => e.name),
    ['ZQ Sled Drag'],
  );
  assert.doesNotMatch(JSON.stringify(first), /\b(one|two)\b|@|user_id|tenant_id|private-token|999/i);
  const second = read(two, today);
  assert.equal(second.routines[0]?.exercises[0]?.last_weight, 999);
  assert.equal(second.weight_unit, 'kg');
  assert.deepEqual(
    second.routines.map((r) => r.name),
    ['Of user two'],
  );
  assert.equal(second.objective?.name, 'Goal of two');
  for (const rows of [second.constraints, second.ailments, second.events, second.recent_activities])
    assert.deepEqual(rows, []);
  assert.deepEqual(read(one, today), first);
});

test('a worsening ankle flags primary and secondary leg work, then blocks it without blocking plank', () => {
  const db = sampleDatabase();
  db.exec(`UPDATE objectives SET demands_profile = '{"search_terms":["squat","walk","plank","squat"]}' WHERE id = 1`);
  const read = coachContext(db);
  assert.equal(read(one, today).exercises[0]?.gate, null);
  db.exec(`INSERT INTO ailment_check_ins VALUES (4, 2, '2028-05-09', 5, NULL, '2028-05-09')`);
  assert.deepEqual(
    read(one, today).exercises.map((e) => [e.name, e.gate]),
    [
      ['Barbell Squat', 'warn'],
      ['Barbell Full Squat', 'warn'],
      ["Farmer's Walk", 'warn'],
      ['Plank', null],
    ],
  );
  db.exec('UPDATE ailment_check_ins SET severity = 8 WHERE id = 4');
  const blocked = read(one, today);
  assert.deepEqual(
    blocked.exercises.map((e) => e.name),
    ['Plank'],
  );
  assert.deepEqual(
    blocked.routines[0]?.exercises.map((e) => e.gate),
    ['block', 'block', null],
  );
  db.exec("UPDATE ailment_episodes SET label = 'Elbow' WHERE id = 2");
  assert.equal(read(one, today).exercises[0]?.gate, null);
});

test('old check-ins leave the trend without erasing the latest severity or extending a finished peak', () => {
  const context = coachContext(sampleDatabase())(one, '2028-06-20');
  assert.equal(context.objective?.name, 'Stay strong');
  assert.equal(context.ailments[0]?.latest_severity, 4);
  assert.deepEqual(context.ailments[0]?.check_ins, []);
});

test('planned weekly and multi-day events never count as recent completed load', () => {
  const db = sampleDatabase();
  const context = coachContext(db)(one, today);
  assert.deepEqual(context.recent_activities, []);
  assert.deepEqual(
    context.events.slice(0, 3).map((e) => [e.name, e.occurrence_date, e.occurrence_end_date]),
    [
      ['Climbing evening', '2028-05-16', null],
      ['Climbing evening', '2028-05-23', null],
      ['Hut trip', '2028-05-26', '2028-05-28'],
    ],
  );
  const earlier = coachContext(db)(one, '2028-05-05');
  assert.deepEqual(
    earlier.recent_activities.map((a) => [a.name, a.duration_min, a.metabolic_cost_kj]),
    [['Invented Ridge', 240, 7708.4]],
  );
});

test('first use gets default preferences without creating settings or accepting a mismatched tenant', () => {
  const db = sampleDatabase();
  db.exec("DELETE FROM user_settings WHERE user_id = 'two'");
  const read = coachContext(db);
  const context = read(two, today);
  assert.equal(context.weight_unit, 'lb');
  assert.deepEqual(context.preferred_weekdays, []);
  assert.equal(db.prepare("SELECT 1 FROM user_settings WHERE user_id = 'two'").get(), undefined);
  assert.throws(() => read({ user: 'two', tenant: 'one' }, today), /Missing coach settings/);
});

test('malformed muscle data cannot silently bypass an injury warning', () => {
  const db = sampleDatabase();
  db.exec("UPDATE exercises SET secondary_muscles = 'invalid' WHERE id = 1");
  assert.throws(() => coachContext(db)(one, today), { message: 'Invalid JSON in database' });
});

test('an activity cannot expose a goal belonging to another user', () => {
  const db = sampleDatabase();
  db.exec('UPDATE activity_details SET objective_id = 5 WHERE session_id = 9');
  assert.throws(() => coachContext(db)(one, today), { message: 'Unknown activity objective' });
});

for (const [failure, change] of [
  ['an invalid injury status', "UPDATE ailment_episodes SET status = 'invalid' WHERE id = 2"],
  ['an invalid constraint flag', 'UPDATE training_constraints SET is_active = 2 WHERE id = 1'],
  ['missing activity details', 'DELETE FROM activity_details WHERE session_id = 9'],
] as const) {
  test(`${failure} cannot silently remove a training limit`, () => {
    const db = sampleDatabase();
    db.exec(change);
    assert.throws(() => coachContext(db)(one, today), ZodError);
  });
}

const generate = '/app/api/coach/generate';
const post = { method: 'POST', body: JSON.stringify({ message: 'Make a plan' }) };
const phase = { start_date: '2028-05-15', duration_weeks: 1, schedule: [{ template_id: 1, weekday: 'monday' }] };
const plan = { name: 'Training', phases: [phase] };

const evening = () => new Date('2028-05-11T02:00:00Z');
const headers = { 'X-Time-Zone': 'America/Los_Angeles' };

test('the coach believes it is tomorrow', async () => {
  const contexts: unknown[] = [];
  const ask = sampleApp({
    now: evening,
    askModel: async (messages) => {
      contexts.push(JSON.parse(messages[1]?.content.split('\n')[1] ?? ''));
      return plan;
    },
  });
  assert.equal((await ask(generate, { ...post, headers })).status, 200);
  assert.equal((await ask(generate, post)).status, 200);
  assert.partialDeepStrictEqual(contexts[0], { today, today_weekday: 2 });
  assert.partialDeepStrictEqual(contexts[1], { today: '2028-05-11', today_weekday: 3 });
});

test('a revision counts and saves this evening’s workout with a UTC timestamp', async () => {
  const db = sampleDatabase();
  const spec = { name: plan.name, start_date: today, duration_weeks: 1, schedule: [{ template_id: 1, weekday: 2 }] };
  const ask = sampleApp({ db, now: evening, askModel: async () => spec });
  const path = '/app/api/coach/programs/1';
  const preview = await ask(`${path}/modify`, { ...post, headers });
  assert.partialDeepStrictEqual(await preview.json(), { future_count: 1 });
  const saved = await ask(path, { method: 'PUT', headers, body: JSON.stringify({ spec }) });
  assert.equal(saved.status, 200);
  const workout = db
    .prepare("SELECT scheduled_date, created_at FROM planned_workouts WHERE program_id = 1 AND status = 'planned'")
    .get();
  assert.equal(workout?.scheduled_date, today);
  assert.equal(workout?.created_at, '2028-05-11 02:00:00.000000');
});

test('the recorded flat answer gives the same workouts and plan without saving', async () => {
  const { parts } = JSON.parse(readFileSync('test/answers/requests.json', 'utf8'));
  const { method, path, body, model, answer } = parts.find((p: { part: string }) => p.part === 'coach: a new plan')
    .requests[0];
  const db = sampleDatabase();
  const before = db.prepare('SELECT total_changes()').get();
  const ask = sampleApp({ db, askModel: async () => model });
  const response = await ask(`/app/api${path}`, { method, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  const preview = await response.json();
  assert.deepEqual(preview, { ...answer, spec: Plan.parse(answer.spec) });
  assert.deepEqual(db.prepare('SELECT total_changes()').get(), before);
});

test('an unknown exercise gets one correction naming it, then a 502 without saving', async () => {
  const db = sampleDatabase();
  const before = db.prepare('SELECT total_changes()').get();
  const bad = { ...plan, new_routines: [{ key: 'new', name: 'New', exercises: [{ exercise_id: 9999 }] }] };
  const calls: Parameters<AskModel>[0][] = [];
  const ask = sampleApp({
    db,
    askModel: async (messages) => {
      calls.push(messages);
      return bad;
    },
  });
  const response = await ask(generate, post);
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /9999/);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1]?.at(-2), { role: 'assistant', content: JSON.stringify(bad) });
  assert.match(calls[1]?.at(-1)?.content ?? '', /exercise_id.*9999/);
  assert.deepEqual(db.prepare('SELECT total_changes()').get(), before);
});

test('refinement sends only this athlete’s training context and asks for phases', async () => {
  const calls: Parameters<AskModel>[] = [];
  const ask = sampleApp({
    askModel: async (...args) => {
      calls.push(args);
      return plan;
    },
  });
  const body = JSON.stringify({ message: 'Move the workout', prior_spec: { name: 'Original', ...phase } });
  assert.equal((await ask(generate, { method: 'POST', body })).status, 200);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]);
  const [messages, schema] = calls[0];
  assert.ok(schema.required?.includes('phases'));
  assert.ok(!schema.properties?.schedule);
  assert.equal(messages[0]?.role, 'system');
  assert.ok(messages[0]?.content);
  const request = messages[1]?.content ?? '';
  assert.match(request, /Invented Peak/);
  assert.match(request, /Move the workout/);
  assert.match(request, /Original/);
  assert.doesNotMatch(request, /\b(one|two)\b|@|user_id|tenant_id|sign-in-/i);
});

test('a malformed plan can be corrected with a timed exercise from an existing routine', async () => {
  const corrected = {
    ...plan,
    phases: [{ ...phase, schedule: [{ routine_key: 'hold', weekday: 'monday' }] }],
    new_routines: [{ key: 'hold', name: 'Hold', exercises: [{ exercise_id: 19, duration_seconds: 30 }] }],
  };
  let correction: string | undefined;
  const ask = sampleApp({
    askModel: async (messages) => {
      if (messages.length === 2) return { name: 'Incomplete' };
      correction = messages.at(-1)?.content;
      return corrected;
    },
  });
  const preview = ProgramPreview.parse(await (await ask(generate, post)).json());
  assert.match(correction ?? '', /phases/);
  assert.deepEqual(preview.created_routines[0]?.exercise_names, ['Plank']);
  assert.equal(preview.planned_workouts[0]?.exercises[0]?.target_duration_seconds, 30);
});

test('an ankle warning survives deload notes and a blocked routine cannot reach the preview', async () => {
  const db = sampleDatabase();
  db.exec("INSERT INTO ailment_check_ins VALUES (4, 2, '2028-05-09', 5, NULL, '2028-05-09')");
  const ask = sampleApp({ db, askModel: async () => ({ ...plan, phases: [{ ...phase, deload_weeks: [1] }] }) });
  const preview = ProgramPreview.parse(await (await ask(generate, post)).json());
  const exercises = preview.planned_workouts[0]?.exercises;
  assert.match(exercises?.[0]?.notes ?? '', /⚠.*\nDeload/);
  assert.equal(exercises?.[2]?.notes, 'Deload');
  db.exec('UPDATE ailment_check_ins SET severity = 8 WHERE id = 4');
  assert.equal((await ask(generate, post)).status, 502);
});

test('a missing model gives a 503 and a failed call never exposes the provider error', async () => {
  const unavailable = await sampleApp()(generate, post);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { detail: 'The coach is not available' });
  const ask = sampleApp({
    askModel: async () => {
      throw new Error('private text');
    },
  });
  const failed = await ask(generate, post);
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /private text/);
});

test('a later phase cannot progress another user’s routine or an exercise outside the target routine', async () => {
  for (const progression of [{ template_id: 4 }, { template_id: 1, exercise_id: 10 }, { routine_key: 'missing' }]) {
    const ask = sampleApp({
      askModel: async () => ({ ...plan, phases: [phase, { ...phase, progressions: [progression] }] }),
    });
    assert.equal((await ask(generate, post)).status, 502);
  }
});

test('an athlete with neither routines nor catalog candidates is never sent to the model', async () => {
  let calls = 0;
  const ask = sampleApp({ askModel: async () => ++calls });
  assert.equal((await ask(generate, { ...post, user: 'new' })).status, 400);
  assert.equal(calls, 0);
});

test('an empty saved routine cannot produce workouts with no exercises', async () => {
  const empty = { ...phase, schedule: [{ template_id: 3, weekday: 'monday' }] };
  const request = sampleApp({ askModel: async () => ({ ...plan, phases: [empty] }) });
  assert.equal((await request(generate, post)).status, 502);
});

test('malformed UTF-8 in private instructions stops the call before context leaves the server', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vires-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'coach.txt');
  writeFileSync(path, new Uint8Array([0xff]));
  const context = coachContext(sampleDatabase())(one, today);
  let calls = 0;
  await assert.rejects(
    ask(async () => ++calls, path, context, today, { message: 'Make a plan' }),
    { status: 503 },
  );
  assert.equal(calls, 0);
});

const workout = '/app/api/coach/workout';
const planned = '/app/api/plan/planned';
const day = { message: '40 minutes, my knee hurts', date: '2028-05-10' };
const request = { method: 'POST', body: JSON.stringify(day) };
const press = { exercise_id: 10, sets: 3, reps: 8, rest_seconds: 90 };
const single = { name: 'Upper body', reason: 'Give your knee a rest.', exercises: [press] };

test('one workout uses the surrounding week and saves only on request, without a program or routine', async () => {
  const db = sampleDatabase();
  db.exec(`UPDATE objectives SET demands_profile = '{"search_terms":["ZQ"]}' WHERE id = 1;
    UPDATE planned_workouts SET user_id = 'two', tenant_id = 'two', name = 'Private' WHERE id = 8`);
  const before = db.prepare('SELECT total_changes()').get();
  let prompt = '';
  const ask = sampleApp({
    db,
    askModel: async (messages) => {
      prompt = messages[1]?.content ?? '';
      return {
        ...single,
        exercises: [
          { ...press, weight_factor: 0.75 },
          { exercise_id: 19, sets: 2, duration_seconds: 30, rest_seconds: 20 },
          { ...press, exercise_id: 21 },
        ],
      };
    },
  });
  const preview = WorkoutPreview.parse(await (await ask(workout, request)).json());
  assert.match(prompt, /Extra Saturday/);
  assert.match(prompt, /Legs — Week 4/);
  assert.doesNotMatch(prompt, /Private|Week 3|Week 5/);
  assert.ok(prompt.includes(day.message));
  assert.equal(preview.scheduled_date, day.date);
  assert.equal(preview.reason, single.reason);
  assert.deepEqual(
    preview.exercises.map((e) => [e.exercise_id, e.target_weight, e.target_reps, e.target_duration_seconds]),
    [
      [10, 110, 8, null],
      [19, null, null, 30],
      [21, null, 8, null],
    ],
  );
  assert.deepEqual(db.prepare('SELECT total_changes()').get(), before);
  const response = await ask(planned, { method: 'POST', body: JSON.stringify(preview) });
  assert.equal(response.status, 201);
  const saved = PlannedWorkout.parse(await response.json());
  assert.equal(saved.program_id, null);
  assert.equal(saved.template_id, null);
  assert.equal(saved.scheduled_date, day.date);
  assert.equal(saved.name, single.name);
  assert.equal(saved.status, 'planned');
  assert.deepEqual(
    saved.exercises.map(({ id: _, exercise, ...item }) => ({
      ...item,
      exercise_id: exercise.id,
      exercise_name: exercise.name,
    })),
    preview.exercises,
  );
  assert.deepEqual(await (await ask(`${planned}/${saved.id}`)).json(), saved);
  assert.equal((await ask(`${planned}/${saved.id}`, { user: 'two' })).status, 404);
});

test('absolute weights and unsafe factors require correction before the last working weight can be used', async () => {
  for (const invalid of [{ weight: 200 }, { target_weight: 200 }, { weight_factor: 1.5 }, { weight_factor: 0.49 }]) {
    const calls: Parameters<AskModel>[] = [];
    const ask = sampleApp({
      askModel: async (...args) => {
        calls.push(args);
        return calls.length === 1
          ? { ...single, reason: 'Rejected text', exercises: [{ ...press, ...invalid }] }
          : single;
      },
    });
    const preview = WorkoutPreview.parse(await (await ask(workout, request)).json());
    assert.equal(calls.length, 2);
    assert.match(calls[1]?.[0].at(-1)?.content ?? '', /weight/);
    assert.doesNotMatch(JSON.stringify(calls[1]?.[0].slice(2)), /Rejected text/);
    assert.doesNotMatch(JSON.stringify(calls[0]?.[1]), /"(target_)?weight"/);
    assert.equal(preview.exercises[0]?.target_weight, 145);
  }
});

test('a long explanation gets one correction and a half plate rounds to even', async () => {
  const ask = sampleApp({
    askModel: async (messages) => ({
      ...single,
      reason: messages.length === 2 ? 'First. Second. Third.' : 'First. Second.',
      exercises: [{ ...press, exercise_id: 1, weight_factor: 0.5 }],
    }),
  });
  const preview = WorkoutPreview.parse(await (await ask(workout, request)).json());
  assert.equal(preview.reason, 'First. Second.');
  assert.equal(preview.exercises[0]?.target_weight, 105);
});

test('a blocked exercise or repetitions for a timed hold cannot reach a single workout', async () => {
  const db = sampleDatabase();
  db.exec("INSERT INTO ailment_check_ins VALUES (4, 2, '2028-05-09', 8, NULL, '2028-05-09')");
  for (const exercise_id of [1, 19, 22]) {
    const ask = sampleApp({ db, askModel: async () => ({ ...single, exercises: [{ ...press, exercise_id }] }) });
    assert.equal((await ask(workout, request)).status, 502);
  }
});

test('a private exercise rolls back the entire workout and only an owned routine can seed it', async () => {
  const db = sampleDatabase();
  const ask = sampleApp({ db });
  const save = (body: object) =>
    ask(planned, { method: 'POST', body: JSON.stringify({ scheduled_date: day.date, ...body }) });
  const count = db.prepare('SELECT count(*) FROM planned_workouts');
  const before = count.get();
  assert.equal((await save({ exercises: [{ exercise_id: 1 }, { exercise_id: 22 }] })).status, 400);
  assert.equal((await save({ template_id: 4 })).status, 404);
  assert.deepEqual(count.get(), before);
  const seeded = PlannedWorkout.parse(await (await save({ template_id: 1 })).json());
  assert.equal(seeded.name, 'Legs');
  assert.deepEqual(
    seeded.exercises.map((e) => e.exercise.id),
    [1, 4, 19],
  );
});
