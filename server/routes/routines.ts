import { Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { Exercise, ExerciseBrief } from '../../shared/exercise.ts';
import * as shapes from '../../shared/routine.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { detectSwaps, evaluateSwap } from '../core/swap.ts';
import { column, row, timestamp, transaction } from '../db.ts';

const Time = z
  .string()
  .transform((value) => `${value.replace(' ', 'T').replace(/\.000000$/, '')}Z`)
  .pipe(z.iso.datetime());
const Summary = shapes.TemplateSummary.extend({ updated_at: Time });
const Header = shapes.Template.omit({ exercises: true, swap_feedback: true }).extend({
  created_at: Time,
  updated_at: Time,
});
const Item = shapes.TemplateExercise.omit({ exercise: true }).extend({ exercise_id: z.int() });
const Target = ExerciseBrief.extend({
  primary_muscles: column.json.pipe(Exercise.shape.primary_muscles),
  secondary_muscles: column.json.pipe(Exercise.shape.secondary_muscles),
  is_timed: column.flag,
});
type Owner = Signed['Variables'];

async function json(req: HonoRequest) {
  return req.json<unknown>().catch(() => {
    throw new HTTPException(422, { message: 'Invalid JSON' });
  });
}

export function routines({ db, now }: Outside) {
  const owned = 'user_id = ? AND tenant_id = ? AND id = ?';
  const list = db.prepare(
    `SELECT id, name, notes, updated_at,
      (SELECT count(*) FROM template_exercises WHERE template_id = t.id) AS exercise_count
     FROM workout_templates t WHERE user_id = ? AND tenant_id = ? ORDER BY updated_at DESC`,
  );
  const byId = row(db, Header, `SELECT id, name, notes, created_at, updated_at FROM workout_templates WHERE ${owned}`);
  const items = db.prepare(
    `SELECT id, exercise_id, order_index, target_sets, target_reps, target_weight, target_duration_seconds, rest_seconds, notes
     FROM template_exercises WHERE template_id IN (SELECT id FROM workout_templates WHERE ${owned}) ORDER BY order_index`,
  );
  const target = row(
    db,
    Target,
    `SELECT id, name, equipment, movement_pattern, primary_muscles, secondary_muscles, is_timed
     FROM exercises WHERE (created_by_user_id IS NULL OR created_by_user_id = ?)
       AND (tenant_id IS NULL OR tenant_id = ?) AND id = ?`,
  );
  const insert = db.prepare(
    'INSERT INTO workout_templates (user_id, tenant_id, name, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const update = db.prepare(`UPDATE workout_templates SET name = ?, notes = ?, updated_at = ? WHERE ${owned}`);
  const add = db.prepare(
    `INSERT INTO template_exercises (exercise_id, order_index, target_sets, target_reps, target_weight,
      target_duration_seconds, rest_seconds, notes, template_id)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, id FROM workout_templates WHERE ${owned}`,
  );
  const remove = db.prepare(
    `DELETE FROM template_exercises WHERE id = ? AND template_id IN (SELECT id FROM workout_templates WHERE ${owned})`,
  );
  const unlink = ['planned_workouts', 'workout_sessions'].map((table) =>
    db.prepare(`UPDATE ${table} SET template_id = NULL WHERE user_id = ? AND tenant_id = ? AND template_id = ?`),
  );
  const drop = db.prepare(`DELETE FROM workout_templates WHERE ${owned}`);
  const calendar = readCalendar({ db, now });

  function header({ user, tenant }: Owner, id: number | bigint) {
    const found = byId(user, tenant, id);
    if (!found) throw new HTTPException(404, { message: 'Template not found' });
    return found;
  }

  function exercise({ user, tenant }: Owner, id: number) {
    const found = target(user, tenant, id);
    if (!found) throw new HTTPException(400, { message: `Unknown exercise_id ${id}` });
    return found;
  }

  function detail(owner: Owner, id: number | bigint, swap_feedback: shapes.SwapFeedback[] = []): shapes.Template {
    const fields = header(owner, id);
    const exercises = Item.array()
      .parse(items.all(owner.user, owner.tenant, id))
      .map(({ exercise_id, ...item }) => ({ ...item, exercise: ExerciseBrief.parse(exercise(owner, exercise_id)) }));
    return { ...fields, exercises, swap_feedback };
  }

  function replace(owner: Owner, id: number | bigint, next: shapes.TemplateExerciseInput[]) {
    const key = [owner.user, owner.tenant, id];
    const previous = Item.array().parse(items.all(...key));
    // As in Python, allocate new ids before deleting the previous rows.
    next.forEach((item, index) => {
      add.run(
        exercise(owner, item.exercise_id).id,
        index,
        item.target_sets ?? null,
        item.target_reps ?? null,
        item.target_weight ?? null,
        item.target_duration_seconds ?? null,
        item.rest_seconds ?? null,
        item.notes ?? null,
        ...key,
      );
    });
    for (const item of previous) remove.run(item.id, ...key);
    const before = previous.map((item) => item.exercise_id);
    const after = next.map((item) => item.exercise_id);
    return detectSwaps(before, after).map(([old, replacement]) => {
      const from = exercise(owner, old);
      const to = exercise(owner, replacement);
      return {
        from_exercise: ExerciseBrief.parse(from),
        to_exercise: ExerciseBrief.parse(to),
        ...evaluateSwap(from, to),
      };
    });
  }

  return new Hono<Signed>()
    .get('/templates', (c) => c.json(Summary.array().parse(list.all(c.var.user, c.var.tenant))))
    .post('/templates', async (c) => {
      const body = shapes.TemplateCreate.parse(await json(c.req));
      return c.json(
        transaction(db, () => {
          const at = timestamp(now());
          const { lastInsertRowid: id } = insert.run(c.var.user, c.var.tenant, body.name, body.notes ?? null, at, at);
          if (body.exercises.length) replace(c.var, id, body.exercises);
          return detail(c.var, id);
        }),
        201,
      );
    })
    .get('/templates/:id', (c) => c.json(detail(c.var, shapes.Integer.parse(c.req.param('id')))))
    .put('/templates/:id', async (c) => {
      const id = shapes.Integer.parse(c.req.param('id'));
      const body = shapes.TemplateUpdate.parse(await json(c.req));
      return c.json(
        transaction(db, () => {
          const old = header(c.var, id);
          const name = body.name ?? old.name;
          const notes = body.notes ?? old.notes;
          if (name !== old.name || notes !== old.notes)
            update.run(name, notes, timestamp(now()), c.var.user, c.var.tenant, id);
          return detail(c.var, id, body.exercises ? replace(c.var, id, body.exercises) : []);
        }),
      );
    })
    .delete('/templates/:id', (c) => {
      const id = shapes.Integer.parse(c.req.param('id'));
      transaction(db, () => {
        header(c.var, id);
        for (const statement of unlink) statement.run(c.var.user, c.var.tenant, id);
        drop.run(c.var.user, c.var.tenant, id);
      });
      return c.body(null, 204);
    })
    .get('/plan/calendar', (c) => c.json(calendar(c.var, c.req.query())));
}

// The calendar shows the links that survive a routine edit.
function readCalendar({ db, now }: Outside) {
  const range = z.object({ start: z.iso.date(), end: z.iso.date() });
  const sessions = db.prepare(
    `SELECT 'session' AS kind, substr(started_at, 1, 10) AS date, id, name, template_id, session_type, recurrence_source_id,
       CASE WHEN ended_at IS NOT NULL THEN 'completed' WHEN started_at > ? THEN 'upcoming' ELSE 'in_progress' END AS status,
       (SELECT count(*) FROM session_exercises WHERE session_id = s.id) AS exercise_count
     FROM workout_sessions s WHERE user_id = ? AND tenant_id = ? AND substr(started_at, 1, 10) BETWEEN ? AND ?
     ORDER BY started_at`,
  );
  const planned = db.prepare(
    `SELECT 'planned' AS kind, coalesce(substr(s.started_at, 1, 10), p.scheduled_date) AS date,
       p.id, p.name, p.status, p.program_id, p.template_id, p.objective_id, o.name AS objective_name,
       p.session_id, p.rescheduled_from, (SELECT count(*) FROM planned_exercises WHERE planned_workout_id = p.id) AS exercise_count
     FROM planned_workouts p
     LEFT JOIN workout_sessions s ON s.id = p.session_id AND s.user_id = p.user_id AND s.tenant_id = p.tenant_id
     LEFT JOIN objectives o ON o.id = p.objective_id AND o.user_id = p.user_id AND o.tenant_id = p.tenant_id
     WHERE p.user_id = ? AND p.tenant_id = ? AND p.scheduled_date BETWEEN ? AND ? ORDER BY p.scheduled_date`,
  );
  const weekly = db.prepare(
    `SELECT s.id, s.name, substr(s.started_at, 1, 10) AS first FROM workout_sessions s
     JOIN activity_details a ON a.session_id = s.id WHERE s.user_id = ? AND s.tenant_id = ?
       AND s.session_type = 'activity' AND a.recurrence = 'weekly'`,
  );
  const objectives = db.prepare(
    `SELECT o.id, o.name, o.target_date, o.event_end_date, min(p.scheduled_date) AS first
     FROM objectives o LEFT JOIN planned_workouts p
       ON p.objective_id = o.id AND p.user_id = o.user_id AND p.tenant_id = o.tenant_id
     WHERE o.user_id = ? AND o.tenant_id = ? AND o.kind = 'dated' AND o.target_date IS NOT NULL
     GROUP BY o.id ORDER BY o.target_date`,
  );
  const ailments = db.prepare(
    `SELECT id, label AS name, status, onset_date, resolved_at FROM ailment_episodes
     WHERE user_id = ? AND tenant_id = ? AND onset_date <= ? AND (resolved_at IS NULL OR resolved_at >= ?)`,
  );
  const Entry = shapes.CalendarEntry;
  const Session = Entry.extend({ recurrence_source_id: z.int().nullable() });
  const Day = z.iso.date();
  const Series = Entry.pick({ id: true, name: true }).extend({ first: Day });
  const Objective = Series.extend({ target_date: Day, event_end_date: Day.nullable(), first: Day.nullable() });
  const Ailment = Entry.pick({ id: true, name: true, status: true }).extend({
    onset_date: Day,
    resolved_at: Day.nullable(),
  });

  return ({ user, tenant }: Owner, query: Record<string, string | undefined>) => {
    const { start, end } = range.parse(query);
    if (end < start) throw new HTTPException(400, { message: 'end must be on or after start' });
    const at = now();
    const actual = Session.array().parse(sessions.all(timestamp(at), user, tenant, start, end));
    const plans = Entry.array().parse(planned.all(user, tenant, start, end));
    const statuses = new Map(actual.map((s) => [s.id, s.status]));
    const fulfilled = new Set(plans.map((p) => p.session_id));
    const entries = actual.filter((s) => !fulfilled.has(s.id)).map((s) => Entry.parse(s));
    function days(first: string, last: string, step = 1) {
      const day = 86400000;
      const from = Date.parse(first);
      const skip = Math.max(0, Math.ceil((Date.parse(start) - from) / (day * step)));
      const until = Date.parse(last < end ? last : end);
      const dates = [];
      for (let t = from + skip * day * step; t <= until; t += step * day)
        dates.push(new Date(t).toISOString().slice(0, 10));
      return dates;
    }
    for (const { id, name, first } of Series.array().parse(weekly.all(user, tenant))) {
      const logged = new Set(actual.filter((s) => s.recurrence_source_id === id).map((s) => s.date));
      for (const date of days(first, end, 7))
        if (date !== first && !logged.has(date))
          entries.push(
            Entry.parse({
              kind: 'session',
              date,
              id,
              name,
              status: 'upcoming',
              session_type: 'activity',
              exercise_count: 0,
              virtual: true,
            }),
          );
    }
    for (const plan of plans) {
      if (plan.session_id !== null) plan.status = statuses.get(plan.session_id) ?? plan.status;
      entries.push(plan);
    }
    for (const { id, name, target_date: target, event_end_date, first } of Objective.array().parse(
      objectives.all(user, tenant),
    )) {
      const fields = { id, name, objective_id: id, objective_name: name, exercise_count: 0 };
      for (const date of days(target, event_end_date ?? target))
        entries.push(Entry.parse({ ...fields, kind: 'objective', date, status: date === target ? 'peak' : 'event' }));
      if (first && first < target)
        for (const date of days(first, target))
          entries.push(Entry.parse({ ...fields, kind: 'objective_block', date, status: 'block' }));
    }
    for (const { onset_date, resolved_at, ...fields } of Ailment.array().parse(
      ailments.all(user, tenant, end, start),
    )) {
      for (const date of days(onset_date, resolved_at ?? at.toISOString().slice(0, 10)))
        entries.push(Entry.parse({ ...fields, kind: 'ailment', date, exercise_count: 0 }));
    }
    return entries.sort((a, b) => a.date.localeCompare(b.date));
  };
}
