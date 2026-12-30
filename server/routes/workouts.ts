import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { ExerciseBrief, ExercisePerformance } from '../../shared/exercise.ts';
import { Integer } from '../../shared/routine.ts';
import * as shapes from '../../shared/workout.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, row, timestamp } from '../db.ts';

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
type Owner = Signed['Variables'];

// At two decimal places only .125 and .625 are exact binary ties where toFixed rounds away from even.
function volume(value: number) {
  const fraction = Math.abs(value % 1);
  return fraction === 0.125 || fraction === 0.625 ? Math.trunc(value * 100) / 100 : Number(value.toFixed(2));
}

export function workouts({ db, now }: Outside) {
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
    `SELECT template_key, duration_s, regions, intensity, pack_weight_kg,
    bodyweight_kg, distance_m, elevation_gain_m, terrain, metabolic_cost_kj, source, sport, event_end_date, recurrence, objective_id
    FROM activity_details WHERE session_id IN (${session})`,
  );
  const items = db.prepare(
    `SELECT id, exercise_id, order_index, target_sets, target_reps, target_weight,
      target_duration_seconds, rest_seconds, notes
    FROM session_exercises WHERE session_id IN (${session}) ORDER BY order_index`,
  );
  const exercise = row(
    db,
    Brief,
    `SELECT id, name, primary_muscles, equipment, is_timed, movement_pattern FROM exercises
    WHERE (created_by_user_id IS NULL OR created_by_user_id = ?) AND (tenant_id IS NULL OR tenant_id = ?) AND id = ?`,
  );
  const entries = db.prepare(
    `SELECT id, set_number, reps, weight, rpe, duration_seconds, is_warmup, completed_at, client_uuid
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
      total_volume: volume(total),
      activity: activity(...key) ?? null,
    };
  }

  function detail(owner: Owner, id: number): shapes.WorkoutSession {
    const key = [owner.user, owner.tenant, id];
    const fields = byId(...key);
    if (!fields) throw new HTTPException(404, { message: 'Workout not found' });
    const exercises = Item.array()
      .parse(items.all(...key))
      .map(({ exercise_id, ...item }) => {
        const brief = exercise(owner.user, owner.tenant, exercise_id);
        if (!brief) throw new HTTPException(404, { message: 'Exercise not found' });
        const last = previous(owner.user, owner.tenant, exercise_id, id);
        return {
          ...item,
          exercise: brief,
          sets: sets(owner, item.id),
          previous_performance: last ? ExercisePerformance.parse({ ...last, sets: sets(owner, last.id) }) : null,
        };
      });
    return { ...fields, exercises, activity: activity(...key) ?? null };
  }

  return new Hono<Signed>()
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
