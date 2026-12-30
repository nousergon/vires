import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { GenerateRequest, ProgramPreview } from '../../shared/coach.ts';
import type { Plan } from '../../shared/plan.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { ask, unavailable } from '../coach/ask.ts';
import { coachContext } from '../coach/context.ts';
import type { Config } from '../config.ts';
import { materialize } from '../core/plan.ts';

// Python includes explicit nulls even when the model omitted an optional target.
function previewSpec(plan: Plan) {
  const target = { template_id: null, routine_key: null };
  return {
    ...plan,
    new_routines: plan.new_routines.map((r) => ({
      ...r,
      exercises: r.exercises.map((e) => ({
        sets: null,
        reps: null,
        weight: null,
        duration_seconds: null,
        rest_seconds: null,
        ...e,
      })),
    })),
    phases: plan.phases.map((phase) => ({
      ...phase,
      schedule: phase.schedule.map((entry) => ({ ...target, ...entry })),
      progressions: phase.progressions.map((rule) => ({
        ...target,
        exercise_id: null,
        sets: null,
        seed_weight: null,
        ...rule,
        reps: rule.reps ? { steps: null, ...rule.reps } : null,
        weight: rule.weight ? { steps: null, ...rule.weight } : null,
      })),
    })),
  };
}

export function coach(outside: Outside, { coachPromptPath }: Config) {
  const read = coachContext(outside);
  return new Hono<Signed>().post('/coach/generate', async (c) => {
    const request = GenerateRequest.parse(
      await c.req.json<unknown>().catch(() => {
        throw new HTTPException(422, { message: 'Invalid JSON' });
      }),
    );
    if (!outside.askModel) throw unavailable();
    const context = read(c.var);
    if (!context.routines.length && !context.exercises.length)
      throw new HTTPException(400, { message: 'Create a routine or set an objective before asking the coach.' });
    const { spec, exercises } = await ask(outside.askModel, coachPromptPath, context, outside.now(), request);
    const meta = new Map(exercises.map((e) => [e.exercise_id, e]));
    const { start_date, end_date, workouts } = materialize(spec, { ...context, exercises });
    const created_routines = spec.new_routines.map(({ key, name, exercises }) => ({
      key,
      name,
      exercise_names: exercises.map((e) => meta.get(e.exercise_id)?.name),
    }));
    const planned_workouts = workouts.map(({ objective_id: _, ...workout }) => {
      for (const exercise of workout.exercises) {
        if (meta.get(exercise.exercise_id)?.gate === 'warn')
          exercise.notes = ['⚠ Ailment check-in', exercise.notes].filter(Boolean).join('\n');
      }
      return workout;
    });
    return c.json(
      ProgramPreview.parse({
        name: spec.name,
        coach_summary: spec.coach_summary,
        start_date,
        end_date,
        weight_unit: context.weight_unit,
        spec: previewSpec(spec),
        created_routines,
        planned_workouts,
      }),
    );
  });
}
