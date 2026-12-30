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
    });
}
