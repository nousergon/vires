import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import {
  PlanChangeEvent,
  PlannedExercise,
  PlannedWorkout,
  PlannedWorkoutCreate,
  ProgramSummary,
} from '../../shared/calendar.ts';
import { ExerciseBrief } from '../../shared/exercise.ts';
import { Program } from '../../shared/program.ts';
import { Integer, type TemplateExerciseInput } from '../../shared/routine.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, type Database, row, timestamp, transaction } from '../db.ts';

const Header = PlannedWorkout.omit({ exercises: true });
const Item = PlannedExercise.omit({ exercise: true }).extend({ exercise_id: z.int() });
const Brief = ExerciseBrief.extend({
  primary_muscles: column.json.pipe(ExerciseBrief.shape.primary_muscles),
  is_timed: column.flag,
});
const Time = z
  .string()
  .transform((value) => `${value.replace(' ', 'T').replace(/\.000000$/, '')}Z`)
  .pipe(z.iso.datetime());
const Change = PlanChangeEvent.extend({
  detail: column.json.nullable().pipe(PlanChangeEvent.shape.detail),
  created_at: Time,
});

const owned = 'user_id = ? AND tenant_id = ? AND id = ?';
const fields =
  "p.id, p.name, p.goal_text, NULLIF(json_extract(p.spec, '$.coach_summary'), '') AS coach_summary, p.objective_id, p.start_date, p.end_date, p.status";

function plannedWorkout(db: Database) {
  const planned = row(
    db,
    Header,
    `SELECT id, program_id, template_id, objective_id, scheduled_date, rescheduled_from, name,
       notes, week_index, status, created_by, session_id FROM planned_workouts WHERE ${owned}`,
  );
  const items = db.prepare(
    `SELECT id, exercise_id, order_index, target_sets, target_reps, target_weight, target_duration_seconds, rest_seconds, notes
     FROM planned_exercises WHERE planned_workout_id IN (SELECT id FROM planned_workouts WHERE ${owned})
     ORDER BY order_index`,
  );
  const exercise = row(
    db,
    Brief,
    `SELECT id, name, primary_muscles, equipment, is_timed, movement_pattern FROM exercises
     WHERE (created_by_user_id IS NULL OR created_by_user_id = ?) AND (tenant_id IS NULL OR tenant_id = ?) AND id = ?`,
  );
  return ({ user, tenant }: Signed['Variables'], id: number) => {
    const header = planned(user, tenant, id);
    if (!header) throw new HTTPException(404, { message: 'Planned workout not found' });
    const exercises = Item.array()
      .parse(items.all(user, tenant, id))
      .map(({ exercise_id, ...item }) => ({ ...item, exercise: exercise(user, tenant, exercise_id) }));
    return PlannedWorkout.parse({ ...header, exercises });
  };
}

export function programDetail(db: Database) {
  const workout = plannedWorkout(db);
  const header = row(
    db,
    Program.omit({ planned_workouts: true }).extend({ created_at: Time }),
    `SELECT ${fields}, p.notes, p.created_at FROM programs p WHERE ${owned}`,
  );
  const ids = db.prepare(`SELECT id FROM planned_workouts WHERE user_id = ? AND tenant_id = ? AND program_id = ?
    ORDER BY scheduled_date, id`);
  return (owner: Signed['Variables'], id: number) => {
    const key = [owner.user, owner.tenant, id];
    const program = header(...key);
    if (!program) throw new HTTPException(404, { message: 'Program not found' });
    const planned_workouts = Header.pick({ id: true })
      .array()
      .parse(ids.all(...key))
      .map((w) => workout(owner, w.id));
    return { ...program, planned_workouts };
  };
}

export function addPlannedExercises(db: Database) {
  const target = db.prepare(`INSERT INTO planned_exercises (exercise_id, order_index, target_sets, target_reps,
    target_weight, target_duration_seconds, rest_seconds, notes, planned_workout_id)
    SELECT e.id, ?, ?, ?, ?, ?, ?, ?, w.id FROM planned_workouts w JOIN exercises e ON e.id = ?
    WHERE w.user_id = ? AND w.tenant_id = ? AND w.id = ?
      AND (e.created_by_user_id IS NULL OR e.created_by_user_id = w.user_id)
      AND (e.tenant_id IS NULL OR e.tenant_id = w.tenant_id)`);
  return ({ user, tenant }: Signed['Variables'], id: number | bigint, items: TemplateExerciseInput[]) => {
    for (const [index, e] of items.entries()) {
      const result = target.run(
        index,
        e.target_sets ?? null,
        e.target_reps ?? null,
        e.target_weight ?? null,
        e.target_duration_seconds ?? null,
        e.rest_seconds ?? null,
        e.notes ?? null,
        e.exercise_id,
        user,
        tenant,
        id,
      );
      if (!result.changes) throw new HTTPException(400, { message: 'Unknown exercise_id' });
    }
  };
}

export function plan({ db, now }: Outside) {
  const workout = plannedWorkout(db);
  const template = row(db, Header.pick({ name: true }), `SELECT name FROM workout_templates WHERE ${owned}`);
  const items = db.prepare(`SELECT id, exercise_id, order_index, target_sets, target_reps, target_weight,
    target_duration_seconds, rest_seconds, notes FROM template_exercises
    WHERE template_id IN (SELECT id FROM workout_templates WHERE ${owned}) ORDER BY order_index`);
  const insert = db.prepare(`INSERT INTO planned_workouts (user_id, tenant_id, template_id, scheduled_date, name,
    notes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'user', ?)`);
  const addExercises = addPlannedExercises(db);
  return new Hono<Signed>()
    .post('/plan/planned', async (c) => {
      const { user, tenant } = c.var;
      const body = PlannedWorkoutCreate.parse(
        await c.req.json().catch(() => {
          throw new HTTPException(422, { message: 'Invalid JSON' });
        }),
      );
      const saved = transaction(db, () => {
        const { template_id, scheduled_date, notes } = body;
        let { name, exercises } = body;
        if (template_id != null) {
          const routine = template(user, tenant, template_id);
          if (!routine) throw new HTTPException(404, { message: 'Template not found' });
          name ||= routine.name;
          exercises ??= Item.array().parse(items.all(user, tenant, template_id));
        }
        const id = Number(
          insert.run(
            user,
            tenant,
            template_id ?? null,
            scheduled_date,
            name || 'Workout',
            notes ?? null,
            timestamp(now()),
          ).lastInsertRowid,
        );
        addExercises(c.var, id, exercises ?? []);
        return workout(c.var, id);
      });
      return c.json(saved, 201);
    })
    .get('/plan/planned/:id', (c) => c.json(workout(c.var, Integer.parse(c.req.param('id')))));
}

export function programs({ db }: Outside) {
  const programs = db.prepare(
    `SELECT ${fields}, count(w.id) AS planned_count,
       count(w.id) FILTER (WHERE w.status = 'completed') AS completed_count
     FROM programs p LEFT JOIN planned_workouts w
       ON w.program_id = p.id AND w.user_id = p.user_id AND w.tenant_id = p.tenant_id
     WHERE p.user_id = ? AND p.tenant_id = ? GROUP BY p.id ORDER BY p.created_at DESC`,
  );
  const program = db.prepare(`SELECT id FROM programs WHERE ${owned}`);
  const changes = db.prepare(
    `SELECT id, program_id, session_id, source, trigger, summary, detail, created_at
     FROM plan_change_events WHERE user_id = ? AND tenant_id = ? AND program_id = ?
     ORDER BY created_at DESC, id DESC`,
  );

  const unlink = db.prepare(
    `UPDATE workout_sessions SET planned_workout_id = NULL WHERE user_id = ? AND tenant_id = ?
       AND planned_workout_id IN (SELECT id FROM planned_workouts WHERE user_id = ? AND tenant_id = ? AND program_id = ?)`,
  );
  const remove = db.prepare(`DELETE FROM programs WHERE ${owned}`);

  function requireProgram(user: string, tenant: string, id: number) {
    if (!program.get(user, tenant, id)) throw new HTTPException(404, { message: 'Program not found' });
  }

  return new Hono<Signed>()
    .delete('/plan/programs/:id', (c) => {
      const { user, tenant } = c.var;
      const id = Integer.parse(c.req.param('id'));
      transaction(db, () => {
        requireProgram(user, tenant, id);
        // The plan cascades to its scheduled workouts. The sessions and their sets stay in history.
        unlink.run(user, tenant, user, tenant, id);
        remove.run(user, tenant, id);
      });
      return c.body(null, 204);
    })
    .get('/plan/programs', (c) => c.json(ProgramSummary.array().parse(programs.all(c.var.user, c.var.tenant))))
    .get('/coach/programs/:id/changes', (c) => {
      const { user, tenant } = c.var;
      const id = Integer.parse(c.req.param('id'));
      requireProgram(user, tenant, id);
      return c.json(Change.array().parse(changes.all(user, tenant, id)));
    });
}
