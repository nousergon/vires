import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { PlanChangeEvent, PlannedExercise, PlannedWorkout, ProgramSummary } from '../../shared/calendar.ts';
import { ExerciseBrief } from '../../shared/exercise.ts';
import { Integer } from '../../shared/routine.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { column, row } from '../db.ts';

const Header = PlannedWorkout.omit({ exercises: true });
const Item = PlannedExercise.omit({ exercise: true }).extend({ exercise_id: z.int() });
const Brief = ExerciseBrief.extend({
  primary_muscles: column.json.pipe(ExerciseBrief.shape.primary_muscles),
  is_timed: column.flag,
});
const Change = PlanChangeEvent.extend({
  detail: column.json.nullable().pipe(PlanChangeEvent.shape.detail),
  created_at: z
    .string()
    .transform((value) => `${value.replace(' ', 'T').replace(/\.000000$/, '')}Z`)
    .pipe(PlanChangeEvent.shape.created_at),
});

export function plan({ db }: Outside) {
  const owned = 'user_id = ? AND tenant_id = ? AND id = ?';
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
  const programs = db.prepare(
    `SELECT p.id, p.name, p.goal_text, NULLIF(json_extract(p.spec, '$.coach_summary'), '') AS coach_summary,
       p.objective_id, p.start_date, p.end_date, p.status, count(w.id) AS planned_count,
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

  return new Hono<Signed>()
    .get('/plan/planned/:id', (c) => {
      const { user, tenant } = c.var;
      const id = Integer.parse(c.req.param('id'));
      const header = planned(user, tenant, id);
      if (!header) throw new HTTPException(404, { message: 'Planned workout not found' });
      const exercises = Item.array()
        .parse(items.all(user, tenant, id))
        .map(({ exercise_id, ...item }) => ({ ...item, exercise: exercise(user, tenant, exercise_id) }));
      return c.json(PlannedWorkout.parse({ ...header, exercises }));
    })
    .get('/plan/programs', (c) => c.json(ProgramSummary.array().parse(programs.all(c.var.user, c.var.tenant))))
    .get('/coach/programs/:id/changes', (c) => {
      const { user, tenant } = c.var;
      const id = Integer.parse(c.req.param('id'));
      if (!program.get(user, tenant, id)) throw new HTTPException(404, { message: 'Program not found' });
      return c.json(Change.array().parse(changes.all(user, tenant, id)));
    });
}
