import { randomUUID } from 'node:crypto';
import { Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { PlannedExercise, type PlannedWorkout } from '../../shared/calendar.ts';
import { ExerciseBrief, ExercisePerformance } from '../../shared/exercise.ts';
import { AilmentEpisode } from '../../shared/limits.ts';
import { Integer } from '../../shared/routine.ts';
import * as shapes from '../../shared/workout.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { ailmentGate } from '../coach/context.ts';
import type { Config } from '../config.ts';
import { round } from '../core/round.ts';
import { AUTOREG_LOOKAHEAD, autoregulate } from '../core/weights.ts';
import { column, row, timestamp, transaction } from '../db.ts';
import { log } from '../log.ts';
import { activities } from './activities.ts';
import { plannedWorkout } from './plan.ts';
import { userSettings } from './settings.ts';

const Limit = Integer.pipe(z.int().min(1).max(100));
const Offset = Integer.pipe(z.int().min(0));
const Time = z
  .string()
  .transform((value) => `${value.replace(' ', 'T').replace(/\.000000$/, '')}Z`)
  .pipe(z.iso.datetime());
const Tags = column.json.pipe(shapes.WorkoutSession.shape.tags);
const Summary = shapes.WorkoutSummary.omit({
  activity: true,
  exercise_count: true,
  set_count: true,
  total_volume: true,
}).extend({
  started_at: Time,
  ended_at: Time.nullable(),
  tags: Tags,
});
const Header = shapes.WorkoutSession.omit({ activity: true, exercises: true }).extend(Summary.shape);
const Item = shapes.SessionExercise.omit({ exercise: true, sets: true, previous_performance: true }).extend({
  exercise_id: z.int(),
});
const Brief = ExerciseBrief.extend({
  primary_muscles: column.json.pipe(ExerciseBrief.shape.primary_muscles),
  is_timed: column.flag,
});
const Entry = shapes.SetEntry.extend({ is_warmup: column.flag, completed_at: Time.nullable() });
const Previous = ExercisePerformance.omit({ sets: true }).extend({ id: z.int(), date: Time });
const Upcoming = PlannedExercise.pick({ id: true, target_weight: true, target_duration_seconds: true });
type Owner = Signed['Variables'];

const Episode = AilmentEpisode.pick({ label: true, status: true, latest_severity: true });
const exercisesPath = '/workouts/:id/exercises';
const itemPath = `${exercisesPath}/:exercise`;
const setPath = `${itemPath}/sets`;

async function json(req: HonoRequest) {
  return req.json<unknown>().catch(() => {
    throw new HTTPException(422, { message: 'Invalid JSON' });
  });
}

export function workouts(outside: Outside, { autoregulation }: Config) {
  const { db, now } = outside;
  const owned = 'user_id = ? AND tenant_id = ?';
  const fields = 'id, session_type, name, started_at, ended_at, tags, energy_level, workout_intensity, challenge_level';
  const list = db.prepare(`SELECT ${fields} FROM workout_sessions WHERE ${owned} AND started_at <= ?
    ORDER BY started_at DESC LIMIT ? OFFSET ?`);
  const tags = db.prepare(`SELECT tags FROM workout_sessions WHERE ${owned}`);
  const byId = row(
    db,
    Header,
    `SELECT ${fields}, notes, template_id, recurrence_source_id FROM workout_sessions WHERE ${owned} AND id = ?`,
  );
  const session = `SELECT id FROM workout_sessions WHERE ${owned} AND id = ?`;
  const activity = row(
    db,
    shapes.ActivityDetail,
    `SELECT ${shapes.ActivityDetail.keyof().options.join(', ')} FROM activity_details WHERE session_id IN (${session})`,
  );
  const targets =
    'exercise_id, order_index, target_sets, target_reps, target_weight, target_duration_seconds, rest_seconds, notes';
  const items = db.prepare(
    `SELECT id, ${targets}
    FROM session_exercises WHERE session_id IN (${session}) ORDER BY order_index`,
  );
  const exercise = row(
    db,
    Brief.extend({ secondary_muscles: Brief.shape.primary_muscles }),
    `SELECT id, name, primary_muscles, secondary_muscles, equipment, is_timed, movement_pattern FROM exercises
    WHERE (created_by_user_id IS NULL OR created_by_user_id = ?) AND (tenant_id IS NULL OR tenant_id = ?) AND id = ?`,
  );
  const setFields = 'id, set_number, reps, weight, rpe, duration_seconds, is_warmup, completed_at, client_uuid';
  const entries = db.prepare(
    `SELECT ${setFields}
    FROM set_entries WHERE session_exercise_id IN (
      SELECT se.id FROM session_exercises se JOIN workout_sessions w ON w.id = se.session_id
      WHERE ${owned} AND se.id = ?
    ) ORDER BY set_number`,
  );
  // Limit the candidates before skipping entries without sets.
  const previous = row(
    db,
    Previous,
    `SELECT * FROM (
    SELECT se.id, w.id AS session_id, w.name AS session_name, w.started_at AS date
    FROM session_exercises se JOIN workout_sessions w ON w.id = se.session_id
    WHERE ${owned} AND se.exercise_id = ? AND w.id != ? ORDER BY w.started_at DESC LIMIT 10
  ) candidate WHERE EXISTS (SELECT 1 FROM set_entries WHERE session_exercise_id = candidate.id)
    ORDER BY date DESC LIMIT 1`,
  );

  const checkIns =
    db.prepare(`SELECT label, status, severity AS latest_severity FROM ailment_episodes e LEFT JOIN ailment_check_ins c
    ON c.id = (SELECT id FROM ailment_check_ins WHERE ailment_id = e.id ORDER BY check_in_date DESC, id DESC LIMIT 1)
    WHERE ${owned} AND status != 'resolved' ORDER BY onset_date DESC, e.id DESC`);
  const routine = row(
    db,
    z.object({ name: z.string() }),
    `SELECT name FROM workout_templates WHERE ${owned} AND id = ?`,
  );
  const planned = db.prepare(`SELECT id, ${targets} FROM template_exercises
    WHERE template_id IN (SELECT id FROM workout_templates WHERE ${owned} AND id = ?) ORDER BY order_index`);
  const start = db.prepare(`INSERT INTO workout_sessions (user_id, tenant_id, name, template_id, tags,
    started_at, planned_workout_id) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const scheduledWorkout = plannedWorkout(db);
  const markStarted = db.prepare(`UPDATE planned_workouts SET status = 'completed', session_id = ?
    WHERE ${owned} AND id = ?`);
  const addItem = row(
    db,
    Item,
    `INSERT INTO session_exercises (${targets}, session_id)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, id FROM workout_sessions WHERE ${owned} AND id = ? RETURNING id, ${targets}`,
  );

  const finish = db.prepare(`UPDATE workout_sessions SET ended_at = COALESCE(ended_at, ?),
    energy_level = COALESCE(?, energy_level), workout_intensity = COALESCE(?, workout_intensity),
    challenge_level = COALESCE(?, challenge_level) WHERE ${owned} AND id = ?`);
  const { getOrCreate } = userSettings(outside);
  const fulfilled = row(
    db,
    z.object({ program_id: z.int(), objective_id: z.int().nullable() }),
    `SELECT program_id, objective_id FROM planned_workouts WHERE ${owned} AND program_id IS NOT NULL
    AND id = (SELECT planned_workout_id FROM workout_sessions WHERE ${owned} AND id = ?)`,
  );
  // Only the same block of the season adapts.
  const upcoming = db.prepare(`SELECT e.id, e.target_weight, e.target_duration_seconds
    FROM planned_exercises e JOIN planned_workouts w ON w.id = e.planned_workout_id
    WHERE ${owned} AND w.program_id = ? AND w.objective_id IS ? AND w.status = 'planned'
      AND w.scheduled_date >= ? AND e.exercise_id = ? ORDER BY w.scheduled_date, e.id LIMIT ?`);
  const adjust = db.prepare(`UPDATE planned_exercises SET target_weight = ?, target_duration_seconds = ?
    WHERE id = ? AND planned_workout_id IN (SELECT id FROM planned_workouts WHERE ${owned})`);
  const recordChange = db.prepare(`INSERT INTO plan_change_events
    (user_id, tenant_id, program_id, session_id, source, "trigger", summary, detail, created_at)
    VALUES (?, ?, ?, ?, 'autoregulation', 'performance', ?, ?, ?)`);

  const whichItem = `session_id IN (${session}) AND id = ?`;
  const slot = `SELECT id FROM session_exercises WHERE ${whichItem}`;
  const findSlot = row(db, Item, `SELECT id, ${targets} FROM session_exercises WHERE ${whichItem}`);
  const editItem = db.prepare(
    `UPDATE session_exercises SET (${targets}) = (?, ?, ?, ?, ?, ?, ?, ?) WHERE ${whichItem}`,
  );
  const moveItem = db.prepare(`UPDATE session_exercises SET order_index = ? WHERE ${whichItem}`);
  const removeItem = db.prepare(`DELETE FROM session_exercises WHERE ${whichItem}`);
  const clearSets = db.prepare(`DELETE FROM set_entries WHERE session_exercise_id IN (${slot})`);
  const addSet = row(
    db,
    Entry,
    `INSERT INTO set_entries
    (set_number, reps, weight, rpe, duration_seconds, is_warmup, completed_at, client_uuid, created_at, session_exercise_id)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, id FROM (${slot}) RETURNING ${setFields}`,
  );
  const whichSet = `session_exercise_id IN (${slot}) AND id = ?`;
  const editSet = row(
    db,
    Entry,
    `UPDATE set_entries SET reps = ?, weight = ?, rpe = ?, duration_seconds = ?,
    is_warmup = ?, completed_at = CASE WHEN ? THEN ? ELSE completed_at END
    WHERE ${whichSet} RETURNING ${setFields}`,
  );
  const removeSet = db.prepare(`DELETE FROM set_entries WHERE ${whichSet}`);

  function workoutKey(owner: Owner, req: HonoRequest) {
    const key = [owner.user, owner.tenant, Integer.parse(req.param('id'))] as const;
    if (!byId(...key)) throw new HTTPException(404, { message: 'Workout not found' });
    return key;
  }

  function checkedSlot(owner: Owner, req: HonoRequest) {
    const id = Integer.parse(req.param('exercise'));
    const key = [...workoutKey(owner, req), id] as const;
    const item = findSlot(...key);
    if (!item) throw new HTTPException(404, { message: 'Exercise not in this workout' });
    return { key, item };
  }

  function checkExercise(owner: Owner, id: number) {
    if (!exercise(owner.user, owner.tenant, id)) throw new HTTPException(400, { message: `Unknown exercise_id ${id}` });
  }

  function values(item: shapes.SessionExerciseIn, order: number) {
    return [
      item.exercise_id,
      order,
      item.target_sets ?? null,
      item.target_reps ?? null,
      item.target_weight ?? null,
      item.target_duration_seconds ?? null,
      item.rest_seconds ?? null,
      item.notes ?? null,
    ];
  }

  function sets({ user, tenant }: Owner, id: number) {
    return Entry.array().parse(entries.all(user, tenant, id));
  }

  function summary(owner: Owner, fields: z.infer<typeof Summary>): shapes.WorkoutSummary {
    const key = [owner.user, owner.tenant, fields.id];
    const exercises = Item.array().parse(items.all(...key));
    let count = 0;
    let total = 0;
    for (const item of exercises) {
      for (const set of sets(owner, item.id)) {
        count++;
        if (!set.is_warmup && set.reps && set.weight) total += set.reps * set.weight;
      }
    }
    return {
      ...fields,
      exercise_count: exercises.length,
      set_count: count,
      total_volume: round(total, 2),
      activity: activity(...key) ?? null,
    };
  }

  function itemDetail(
    owner: Owner,
    id: number,
    { exercise_id, ...item }: z.infer<typeof Item>,
  ): shapes.SessionExercise {
    const brief = exercise(owner.user, owner.tenant, exercise_id);
    if (!brief) throw new HTTPException(404, { message: 'Exercise not found' });
    const last = previous(owner.user, owner.tenant, exercise_id, id);
    return {
      ...item,
      exercise: ExerciseBrief.parse(brief),
      sets: sets(owner, item.id),
      previous_performance: last ? ExercisePerformance.parse({ ...last, sets: sets(owner, last.id) }) : null,
    };
  }

  function detail(owner: Owner, id: number): shapes.WorkoutSession {
    const key = [owner.user, owner.tenant, id];
    const fields = byId(...key);
    if (!fields) throw new HTTPException(404, { message: 'Workout not found' });
    const exercises = Item.array()
      .parse(items.all(...key))
      .map((item) => itemDetail(owner, id, item));
    return { ...fields, exercises, activity: activity(...key) ?? null };
  }

  function startWorkout(owner: Owner, body: shapes.WorkoutStart, scheduled?: PlannedWorkout) {
    const { user, tenant } = owner;
    const { flags, blocked, check } = ailmentGate(Episode.array().parse(checkIns.all(user, tenant)));
    if (blocked.length) {
      const names = blocked.map(({ label, latest_severity }) => `${label} (${latest_severity}/10)`).join(', ');
      throw new HTTPException(409, {
        message: `Training is paused for this lower-body/knee ailment: ${names}. Log an improved check-in or resolve the ailment before starting.`,
      });
    }
    const template = body.template_id ?? null;
    let name = body.name ?? null;
    if (template !== null && !scheduled) {
      const found = routine(user, tenant, template);
      if (!found) throw new HTTPException(404, { message: 'Template not found' });
      name ||= found.name;
    }
    const time = timestamp(now());
    const tags = JSON.stringify(body.tags ?? []);
    const id = Number(start.run(user, tenant, name, template, tags, time, scheduled?.id ?? null).lastInsertRowid);
    const prescribed = scheduled
      ? scheduled.exercises.map(({ exercise, ...item }) => ({ ...item, exercise_id: exercise.id }))
      : Item.array().parse(planned.all(user, tenant, template));

    const warnings = flags.map(({ label, latest_severity }) => `${label} at ${latest_severity}/10`).join('; ');
    for (const item of prescribed) {
      const move = exercise(user, tenant, item.exercise_id);
      if (!move) throw new HTTPException(404, { message: 'Exercise not found' });
      let { notes, target_weight } = item;
      if (target_weight !== null && move.equipment === 'dumbbell') target_weight /= 2;
      if (check(move)) {
        const warning = `⚠ Ailment check-in: ${warnings} — consider lighter load or a swap for this exercise.`;
        notes = notes ? `${warning}\n${notes}` : warning;
      }
      addItem(...values({ ...item, target_weight, notes }, item.order_index), user, tenant, id);
    }

    const workout = detail(owner, id);
    for (const item of workout.exercises) seedSets(owner, id, item, time, scheduled !== undefined);
    return workout;
  }

  /** A plan already has this week's step up, so its first sets don't look at the last time. */
  function seedSets(
    { user, tenant }: Owner,
    id: number,
    item: shapes.SessionExercise,
    time = timestamp(now()),
    fromPlan = false,
  ) {
    const history = fromPlan ? [] : (item.previous_performance?.sets ?? []);
    const timed = item.exercise.is_timed;
    for (let i = 0; i < (item.target_sets ?? 0); i++) {
      const last = history[i] ?? history.at(-1);
      const entry = addSet(
        i + 1,
        timed ? null : last?.reps || item.target_reps,
        fromPlan && timed ? null : (last?.weight ?? item.target_weight),
        null,
        timed ? item.target_duration_seconds : null,
        0,
        null,
        randomUUID(),
        time,
        user,
        tenant,
        id,
        item.id,
      );
      if (!entry) throw new HTTPException(404, { message: 'Exercise not in this workout' });
      item.sets.push(entry);
    }
    return item;
  }

  function adaptPlan(owner: Owner, workout: shapes.WorkoutSession) {
    const { user, tenant } = owner;
    const day = fulfilled(user, tenant, user, tenant, workout.id);
    if (!day) return;
    const unit = getOrCreate(owner).weight_unit;
    const instant = now();
    const time = timestamp(instant);
    const today = owner.dayOf(instant);
    const adjustments = [];
    for (const { exercise, sets, ...targets } of workout.exercises) {
      const next = Upcoming.array().parse(
        upcoming.all(user, tenant, day.program_id, day.objective_id, today, exercise.id, AUTOREG_LOOKAHEAD),
      );
      const performed = sets.map((set) => ({ ...set, completed: set.completed_at !== null && !set.is_warmup }));
      const done = { ...targets, is_timed: exercise.is_timed, sets: performed };
      const { planned_after, ...adjustment } = autoregulate(done, unit, next);
      let occurrences_adjusted = 0;
      for (const [index, { id }] of next.entries()) {
        const after = planned_after[index];
        if (!after?.changed) continue;
        adjust.run(after.target_weight, after.target_duration_seconds, id, user, tenant);
        occurrences_adjusted++;
      }
      if (occurrences_adjusted) adjustments.push({ exercise_id: exercise.id, ...adjustment, occurrences_adjusted });
    }
    if (!adjustments.length) return;
    const up = adjustments.filter(({ verdict }) => verdict === 'progress').length;
    const summary = `Autoregulated ${adjustments.length} exercise(s) from your last session (${up} up, ${adjustments.length - up} down).`;
    recordChange.run(user, tenant, day.program_id, workout.id, summary, JSON.stringify({ adjustments }), time);
  }

  return new Hono<Signed>()
    .route('/', activities(outside, detail, json))
    .post('/workouts', async (c) => {
      const body = shapes.WorkoutStart.parse(await json(c.req));
      return c.json(
        transaction(db, () => startWorkout(c.var, body)),
        201,
      );
    })
    .post('/plan/planned/:id/start', (c) => {
      const id = Integer.parse(c.req.param('id'));
      const started = transaction(db, () => {
        const scheduled = scheduledWorkout(c.var, id);
        if (scheduled.session_id !== null) return detail(c.var, scheduled.session_id);
        const { name, template_id } = scheduled;
        const workout = startWorkout(c.var, { name, template_id }, scheduled);
        markStarted.run(workout.id, c.var.user, c.var.tenant, id);
        return workout;
      });
      return c.json(started, 201);
    })
    .post('/workouts/:id/finish', async (c) => {
      const id = Integer.parse(c.req.param('id'));
      const body = shapes.WorkoutFinish.nullable().parse((await c.req.text()) ? await json(c.req) : null);
      const { workout, first } = transaction(db, () => {
        const first = detail(c.var, id).ended_at === null;
        finish.run(
          timestamp(now()),
          body?.energy_level ?? null,
          body?.workout_intensity ?? null,
          body?.challenge_level ?? null,
          c.var.user,
          c.var.tenant,
          id,
        );
        return { workout: detail(c.var, id), first };
      });
      if (first && autoregulation) {
        try {
          transaction(db, () => adaptPlan(c.var, workout));
        } catch (error) {
          // The workout is saved. Only the kind and the place: a message can hold what someone recorded.
          const { name, stack } = error instanceof Error ? error : { name: 'unknown', stack: '' };
          log('plan not adapted', { error: name, at: stack?.match(/^ {4}at .+$/m)?.[0].trim() ?? '' });
        }
      }
      return c.json(workout);
    })
    .post(exercisesPath, async (c) => {
      const body = shapes.SessionExerciseIn.parse(await json(c.req));
      const saved = transaction(db, () => {
        const key = workoutKey(c.var, c.req);
        checkExercise(c.var, body.exercise_id);
        const last = Item.array()
          .parse(items.all(...key))
          .at(-1);
        const item = addItem(...values(body, (last?.order_index ?? -1) + 1), ...key);
        if (!item) throw new HTTPException(404, { message: 'Workout not found' });
        return seedSets(c.var, key[2], itemDetail(c.var, key[2], item));
      });
      return c.json(saved, 201);
    })
    .patch(`${exercisesPath}/reorder`, async (c) => {
      const { exercise_ids } = shapes.SessionExerciseReorder.parse(await json(c.req));
      const saved = transaction(db, () => {
        const key = workoutKey(c.var, c.req);
        const current = Item.array().parse(items.all(...key));
        const ids = new Set(exercise_ids);
        if (ids.size !== current.length || current.some((item) => !ids.has(item.id)))
          throw new HTTPException(400, { message: "exercise_ids must match the session's current exercises exactly" });
        for (const [index, id] of exercise_ids.entries()) moveItem.run(index, ...key, id);
        return detail(c.var, key[2]).exercises;
      });
      return c.json(saved);
    })
    .patch(itemPath, async (c) => {
      const body = shapes.SessionExerciseUpdate.parse(await json(c.req));
      const saved = transaction(db, () => {
        const { key, item } = checkedSlot(c.var, c.req);
        const updated = Item.parse({ ...item, ...body });
        editItem.run(...values(updated, updated.order_index), ...key);
        return itemDetail(c.var, key[2], updated);
      });
      return c.json(saved);
    })
    .post(`${itemPath}/replace`, async (c) => {
      const { exercise_id } = shapes.SessionExerciseReplace.parse(await json(c.req));
      const saved = transaction(db, () => {
        const { key, item } = checkedSlot(c.var, c.req);
        if (item.exercise_id === exercise_id) return itemDetail(c.var, key[2], item);
        checkExercise(c.var, exercise_id);
        const updated = { ...item, exercise_id, target_weight: null, target_duration_seconds: null, notes: null };
        editItem.run(...values(updated, updated.order_index), ...key);
        clearSets.run(...key);
        return seedSets(c.var, key[2], itemDetail(c.var, key[2], updated));
      });
      return c.json(saved);
    })
    .delete(itemPath, (c) => {
      transaction(db, () => removeItem.run(...checkedSlot(c.var, c.req).key));
      return c.body(null, 204);
    })
    .post(setPath, async (c) => {
      const body = shapes.SetIn.parse(await json(c.req));
      const saved = transaction(db, () => {
        const { key } = checkedSlot(c.var, c.req);
        const current = sets(c.var, key[3]);
        const existing = current.find((set) => body.client_uuid != null && set.client_uuid === body.client_uuid);
        if (existing) return existing;
        const number = body.set_number || (current.at(-1)?.set_number ?? 0) + 1;
        const time = timestamp(now());
        const entry = addSet(
          number,
          body.reps ?? null,
          body.weight ?? null,
          body.rpe ?? null,
          body.duration_seconds ?? null,
          Number(body.is_warmup ?? false),
          body.done === false ? null : time,
          body.client_uuid ?? null,
          time,
          ...key,
        );
        if (!entry) throw new HTTPException(404, { message: 'Exercise not in this workout' });
        return entry;
      });
      return c.json(saved, 201);
    })
    .patch(`${setPath}/:set`, async (c) => {
      const body = shapes.SetUpdate.parse(await json(c.req));
      const id = Integer.parse(c.req.param('set'));
      const saved = transaction(db, () => {
        const { key } = checkedSlot(c.var, c.req);
        const current = sets(c.var, key[3]).find((set) => set.id === id);
        // SQLite gives a deleted set's id to a new one, so a late change can name the set that it is for.
        if (!current || (body.client_uuid !== undefined && body.client_uuid !== current.client_uuid))
          throw new HTTPException(404, { message: 'Set not found' });
        const set = shapes.SetEntry.parse({ ...current, ...body });
        const updated = editSet(
          set.reps,
          set.weight,
          set.rpe,
          set.duration_seconds,
          Number(set.is_warmup),
          // A change that comes again keeps the time at which the set was first done.
          Number(body.done != null && body.done !== (current.completed_at !== null)),
          body.done ? timestamp(now()) : null,
          ...key,
          id,
        );
        if (!updated) throw new HTTPException(404, { message: 'Set not found' });
        return updated;
      });
      return c.json(saved);
    })
    .delete(`${setPath}/:set`, (c) => {
      const id = Integer.parse(c.req.param('set'));
      transaction(db, () => {
        if (!removeSet.run(...checkedSlot(c.var, c.req).key, id).changes)
          throw new HTTPException(404, { message: 'Set not found' });
      });
      return c.body(null, 204);
    })
    .get('/workouts', (c) => {
      const limit = Limit.parse(c.req.queries('limit')?.at(-1) ?? 30);
      const offset = Offset.parse(c.req.queries('offset')?.at(-1) ?? 0);
      const rows = list.all(c.var.user, c.var.tenant, timestamp(now()), limit, offset);
      return c.json(
        Summary.array()
          .parse(rows)
          .map((fields) => summary(c.var, fields)),
      );
    })
    .get('/workouts/tags', (c) => {
      const counts = new Map<string, number>();
      for (const row of tags.all(c.var.user, c.var.tenant)) {
        for (const tag of Tags.parse(row.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      const sorted = [...counts].sort(([a, left], [b, right]) => {
        if (left !== right) return right - left;
        // UTF-8 byte order matches Python's Unicode code point order.
        return Buffer.compare(Buffer.from(a.toLowerCase()), Buffer.from(b.toLowerCase()));
      });
      return c.json(sorted.map(([tag]) => tag));
    })
    .get('/workouts/activity-templates', (c) => c.json(templates))
    .get('/workouts/:id', (c) => c.json(detail(c.var, Integer.parse(c.req.param('id')))));
}

function template(
  key: string,
  label: string,
  regions: shapes.LoadRegions,
  intensity: shapes.LoadIntensity,
  route_capable = false,
): shapes.ActivityTemplate {
  return { key, label, regions, intensity, route_capable };
}

const templates = [
  template('walk', 'Walk', 'legs', 'light', true),
  template('run', 'Run', 'legs', 'moderate', true),
  template('hike', 'Hike', 'legs', 'moderate', true),
  template('climbing_indoor_toprope', 'Indoor top-rope', 'upper', 'moderate'),
  template('climbing_bouldering', 'Bouldering', 'upper', 'hard'),
  template('swimming', 'Swimming', 'full', 'moderate'),
  template('cycling', 'Cycling', 'legs', 'moderate'),
  template('yoga', 'Yoga', 'full', 'light'),
  template('tennis', 'Tennis', 'full', 'hard'),
  template('basketball', 'Basketball', 'legs', 'hard'),
  template('soccer', 'Soccer', 'legs', 'hard'),
  template('skiing', 'Skiing / snowboarding', 'legs', 'hard'),
  template('rowing', 'Rowing (erg)', 'full', 'hard'),
  template('martial_arts', 'Martial arts', 'full', 'hard'),
  template('mobility', 'Mobility / stretching', 'full', 'light'),
  template('race', 'Race / competition', 'legs', 'hard'),
  template('league_game', 'League game', 'full', 'hard'),
  template('recreation_event', 'Recreational outing', 'full', 'moderate'),
  template('trip', 'Trip', 'full', 'light'),
  template('rehab_window', 'Rehab window', 'full', 'light'),
];
