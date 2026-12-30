import { Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import {
  ActivityFields,
  ActivityLogInput,
  endDateError,
  MaterializeOccurrence,
  type Terrain,
  WorkoutSessionUpdate,
} from '../../shared/activity.ts';
import { Integer } from '../../shared/routine.ts';
import type { WeightUnit } from '../../shared/settings.ts';
import { ActivityDetail, type WorkoutSession } from '../../shared/workout.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { round } from '../core/round.ts';
import { row, timestamp, transaction } from '../db.ts';
import { userSettings } from './settings.ts';

type Owner = Signed['Variables'];
const factors: Record<Terrain, number> = { treadmill: 1, road: 1, trail: 1.2, offtrail: 1.5, snow: 1.7 };

// Pandolf's equation at the average grade, with walking speed limited to 0.3–2.5 m/s.
function cost(activity: ActivityDetail) {
  const { bodyweight_kg: body, pack_weight_kg: pack, distance_m: distance, duration_s: seconds } = activity;
  if (body === null || pack === null) return activity.metabolic_cost_kj;
  if (!distance || !seconds) return null;
  const speed = Math.min(2.5, Math.max(0.3, distance / seconds));
  const grade = ((activity.elevation_gain_m ?? 0) / distance) * 100;
  const total = body + pack;
  const standing = 1.5 * body + 2 * total * (pack / body) ** 2;
  const terrain = ActivityFields.shape.terrain.catch('trail').parse(activity.terrain);
  const walking = factors[terrain] * total * (1.5 * speed ** 2 + 0.35 * speed * grade);
  return round(((standing + walking) * seconds) / 1000, 1);
}

// SQLite and Python keep six fractional digits. A timestamp without an offset is UTC.
function utc(time: string) {
  const date = new Date(/(Z|[+-]\d\d:\d\d)$/.test(time) ? time : `${time}Z`);
  const fraction = time.match(/\.(\d+)/)?.[1] ?? '';
  return timestamp(date).slice(0, -3) + fraction.padEnd(6, '0').slice(3, 6);
}

function changed<T>(value: T | undefined, previous: T) {
  return value === undefined ? previous : value;
}

function activityDetail(body: WorkoutSessionUpdate, unit: WeightUnit, previous?: ActivityDetail) {
  const kg = unit === 'kg' ? 1 : 0.45359237;
  function convert(value: number | null | undefined, scale: number, stored?: number | null) {
    if (value === undefined) return stored ?? null;
    return value === null ? null : value * scale;
  }
  const activity = ActivityDetail.parse({
    template_key: body.template_key ?? previous?.template_key ?? 'custom',
    duration_s: changed(body.duration_s, previous?.duration_s ?? null),
    regions: body.regions ?? previous?.regions ?? 'full',
    intensity: body.intensity ?? previous?.intensity ?? 'moderate',
    terrain: body.terrain ?? previous?.terrain ?? 'trail',
    source: body.source ?? previous?.source ?? 'manual',
    recurrence: body.recurrence ?? previous?.recurrence ?? 'none',
    sport: changed(body.sport, previous?.sport ?? null),
    event_end_date: changed(body.event_end_date, previous?.event_end_date ?? null),
    objective_id: changed(body.objective_id, previous?.objective_id ?? null),
    pack_weight_kg: convert(body.pack_weight, kg, previous?.pack_weight_kg),
    bodyweight_kg: convert(body.bodyweight, kg, previous?.bodyweight_kg),
    distance_m: convert(body.distance, unit === 'kg' ? 1000 : 1609.344, previous?.distance_m),
    elevation_gain_m: convert(body.elevation_gain, unit === 'kg' ? 1 : 0.3048, previous?.elevation_gain_m),
    metabolic_cost_kj: previous?.metabolic_cost_kj ?? null,
  });
  activity.metabolic_cost_kj = cost(activity);
  return activity;
}

export function activities(
  outside: Outside,
  detail: (owner: Owner, id: number) => WorkoutSession,
  json: (req: HonoRequest) => Promise<unknown>,
) {
  const { db, now } = outside;
  const { getOrCreate } = userSettings(outside);
  const owned = 'user_id = ? AND tenant_id = ?';
  const session = `SELECT id FROM workout_sessions WHERE ${owned} AND id = ?`;
  const objective = db.prepare(`SELECT id FROM objectives WHERE ${owned} AND id = ?`);
  const start = db.prepare(`INSERT INTO workout_sessions
    (user_id, tenant_id, session_type, name, started_at, ended_at, notes, recurrence_source_id)
    VALUES (?, ?, 'activity', ?, ?, ?, ?, ?)`);
  const columns = ActivityDetail.keyof().options;
  const params = columns.map((key) => `:${key}`).join(', ');
  const add = db.prepare(`INSERT INTO activity_details (session_id, created_at, ${columns.join(', ')})
    SELECT id, ?, ${params} FROM (${session})`);
  const edit = db.prepare(`UPDATE activity_details SET (${columns.join(', ')}) = (${params})
    WHERE session_id IN (${session})`);
  // An occurrence inherits the plan, without the series or its recorded route and load.
  const inherited = 'template_key, regions, intensity, duration_s, sport, objective_id';
  const copy = db.prepare(`INSERT INTO activity_details
    (session_id, created_at, ${inherited})
    SELECT ?, ?, ${inherited}
    FROM activity_details WHERE session_id IN (${session})`);
  const update = db.prepare(`UPDATE workout_sessions SET name = ?, started_at = ?, ended_at = ?, notes = ?,
    tags = ?, energy_level = ?, workout_intensity = ?, challenge_level = ? WHERE ${owned} AND id = ?`);
  const existing = row(
    db,
    z.object({ id: z.int() }),
    `SELECT id FROM workout_sessions WHERE ${owned}
    AND recurrence_source_id = ? AND substr(started_at, 1, 10) = ?`,
  );
  const detach = db.prepare(`UPDATE planned_workouts SET session_id = NULL,
    status = CASE WHEN status = 'completed' THEN 'planned' ELSE status END WHERE ${owned} AND session_id = ?`);
  const remove = db.prepare(`DELETE FROM workout_sessions WHERE ${owned} AND id = ?`);

  function checkObjective({ user, tenant }: Owner, id: number | null | undefined) {
    if (id != null && !objective.get(user, tenant, id))
      throw new HTTPException(404, { message: 'Objective not found' });
  }

  function create(owner: Owner, name: string | null, started: string, ended: string | null, template?: WorkoutSession) {
    const { user, tenant } = owner;
    return Number(
      start.run(user, tenant, name, started, ended, template?.notes ?? null, template?.id ?? null).lastInsertRowid,
    );
  }

  return new Hono<Signed>()
    .post('/workouts/activity', async (c) => {
      const body = ActivityLogInput.parse(await json(c.req));
      const saved = transaction(db, () => {
        const current = timestamp(now());
        const started = body.started_at ? utc(body.started_at) : current;
        if (!body.started_at && body.event_end_date && body.event_end_date < started.slice(0, 10))
          throw new HTTPException(400, { message: endDateError });
        checkObjective(c.var, body.objective_id);
        const ended = body.recurrence === 'weekly' || started > current ? null : started;
        const activity = activityDetail(body, getOrCreate(c.var).weight_unit);
        const id = create(c.var, body.name, started, ended);
        add.run(activity, current, c.var.user, c.var.tenant, id);
        return detail(c.var, id);
      });
      return c.json(saved, 201);
    })
    .post('/workouts/:id/occurrences', async (c) => {
      const id = Integer.parse(c.req.param('id'));
      const { occurrence_date } = MaterializeOccurrence.parse(await json(c.req));
      const saved = transaction(db, () => {
        const template = detail(c.var, id);
        const activity = template.activity;
        if (template.session_type !== 'activity' || !activity)
          throw new HTTPException(400, { message: 'Not an activity session' });
        if (activity.recurrence !== 'weekly')
          throw new HTTPException(400, { message: 'Session is not a recurring series' });
        const found = existing(c.var.user, c.var.tenant, id, occurrence_date);
        if (found) return detail(c.var, found.id);
        const started = utc(occurrence_date + template.started_at.slice(10));
        checkObjective(c.var, activity.objective_id);
        const occurrence = create(c.var, template.name, started, null, template);
        copy.run(occurrence, timestamp(now()), c.var.user, c.var.tenant, id);
        return detail(c.var, occurrence);
      });
      return c.json(saved, 201);
    })
    .patch('/workouts/:id', async (c) => {
      const id = Integer.parse(c.req.param('id'));
      const body = WorkoutSessionUpdate.parse(await json(c.req));
      const saved = transaction(db, () => {
        const current = detail(c.var, id);
        const key = [c.var.user, c.var.tenant, id] as const;
        if (current.session_type !== 'activity' && Object.keys(ActivityFields.shape).some((field) => field in body))
          throw new HTTPException(400, { message: 'These fields only apply to an activity session' });
        const started = body.started_at ?? current.started_at;
        const ended = body.ended_at ?? current.ended_at;
        if (current.session_type === 'activity' && !current.activity) throw new Error('Activity detail missing');
        if (current.activity) {
          if (body.recurrence === 'weekly' && current.recurrence_source_id !== null)
            throw new HTTPException(400, { message: "A materialized occurrence can't itself recur" });
          checkObjective(c.var, body.objective_id);
          const next = activityDetail(body, getOrCreate(c.var).weight_unit, current.activity);
          if (next.event_end_date && next.event_end_date < started.slice(0, 10))
            throw new HTTPException(400, { message: endDateError });
          edit.run(next, ...key);
        }
        update.run(
          body.name ?? current.name,
          utc(started),
          ended && utc(ended),
          changed(body.notes, current.notes),
          JSON.stringify(body.tags ?? current.tags),
          changed(body.energy_level, current.energy_level),
          changed(body.workout_intensity, current.workout_intensity),
          changed(body.challenge_level, current.challenge_level),
          ...key,
        );
        return detail(c.var, id);
      });
      return c.json(saved);
    })
    .delete('/workouts/:id', (c) => {
      const key = [c.var.user, c.var.tenant, Integer.parse(c.req.param('id'))] as const;
      transaction(db, () => {
        detach.run(...key);
        if (!remove.run(...key).changes) throw new HTTPException(404, { message: 'Workout not found' });
      });
      return c.body(null, 204);
    });
}
