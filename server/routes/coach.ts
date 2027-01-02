import { Hono, type HonoRequest } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { PlannedWorkout } from '../../shared/calendar.ts';
import { GenerateRequest, ProgramPreview, WorkoutPreview, WorkoutRequest } from '../../shared/coach.ts';
import { Plan } from '../../shared/plan.ts';
import { ModifyRequest, ProgramModifyPreview, SaveProgramRequest } from '../../shared/program.ts';
import { Integer } from '../../shared/routine.ts';
import type { Outside } from '../app.ts';
import type { Signed } from '../auth.ts';
import { ask, unavailable } from '../coach/ask.ts';
import { coachContext } from '../coach/context.ts';
import type { Config } from '../config.ts';
import { materialize, rewriteRoutineRefs } from '../core/plan.ts';
import { column, row, timestamp, transaction } from '../db.ts';
import { addPlannedExercises, programDetail } from './plan.ts';

type Owner = Signed['Variables'];

async function json(req: HonoRequest) {
  return req.json<unknown>().catch(() => {
    throw new HTTPException(422, { message: 'Invalid JSON' });
  });
}

// Python includes explicit nulls even when the model omitted an optional target.
function explicitSpec(plan: Plan) {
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
  const { db, now } = outside;
  const read = coachContext(db);
  const detail = programDetail(db);
  const owned = 'user_id = ? AND tenant_id = ? AND id = ?';
  const program = row(db, z.object({ spec: column.json.nullable() }), `SELECT spec FROM programs WHERE ${owned}`);
  const scheduled = db.prepare(`SELECT id, status, session_id, scheduled_date
    FROM planned_workouts WHERE user_id = ? AND tenant_id = ? AND program_id = ? ORDER BY scheduled_date, id`);
  const Days = PlannedWorkout.pick({ id: true, session_id: true, scheduled_date: true })
    .extend({ status: z.enum(['completed', 'planned', 'skipped']) })
    .array();

  function history({ user, tenant }: Owner, id: number) {
    const days = Days.parse(scheduled.all(user, tenant, id));
    // A later status edit must not make a session's day available for replacement.
    return Object.groupBy(days, (day) => (day.status === 'completed' || day.session_id !== null ? 'kept' : 'open'));
  }

  function existing(owner: Owner, id: number, today: string) {
    const found = program(owner.user, owner.tenant, id);
    if (!found) throw new HTTPException(404, { message: 'Program not found' });
    const { kept = [], open = [] } = history(owner, id);
    const last = kept.at(-1)?.scheduled_date;
    const upcoming = ({ scheduled_date }: { scheduled_date: string }) =>
      scheduled_date >= today && (last === undefined || scheduled_date > last);
    return { ...found, completed_preserved: kept.length, upcoming, open };
  }

  async function preview(
    owner: Owner,
    request: GenerateRequest | WorkoutRequest,
    today = owner.dayOf(now()),
    modifying = false,
  ) {
    if (!outside.askModel) throw unavailable();
    const context = read(owner, today, 'date' in request ? request.date : undefined);
    if (!modifying && !context.routines.length && !context.exercises.length)
      throw new HTTPException(400, { message: 'Create a routine or set an objective before asking the coach.' });
    const { spec: answer, exercises } = await ask(outside.askModel, coachPromptPath, context, today, request).catch(
      (error) => {
        if (modifying && error instanceof HTTPException && error.status === 502)
          throw new HTTPException(502, { message: 'Coach could not modify the plan' });
        throw error;
      },
    );
    const meta = new Map(exercises.map((e) => [e.exercise_id, e]));
    // Run a single day through the plan materializer for the same plate rounding and timed targets.
    const spec =
      'exercises' in answer
        ? Plan.parse({
            name: answer.name,
            start_date: answer.date,
            duration_weeks: 1,
            schedule: [{ routine_key: 'single', weekday: (new Date(answer.date).getUTCDay() + 6) % 7 }],
            new_routines: [
              {
                key: 'single',
                name: answer.name,
                exercises: answer.exercises.map(({ weight_factor, ...item }) => {
                  const last = meta.get(item.exercise_id)?.last_weight;
                  return { ...item, weight: last == null ? null : last * (weight_factor ?? 1) };
                }),
              },
            ],
          })
        : answer;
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
    if ('exercises' in answer)
      return WorkoutPreview.parse({
        name: answer.name,
        reason: answer.reason,
        scheduled_date: answer.date,
        weight_unit: context.weight_unit,
        exercises: planned_workouts[0]?.exercises,
      });
    return ProgramPreview.parse({
      name: spec.name,
      coach_summary: spec.coach_summary,
      start_date,
      end_date,
      weight_unit: context.weight_unit,
      spec: explicitSpec(spec),
      created_routines,
      planned_workouts,
    });
  }

  const exercise = db.prepare(`SELECT id FROM exercises WHERE (created_by_user_id IS NULL OR created_by_user_id = ?)
    AND (tenant_id IS NULL OR tenant_id = ?) AND id = ?`);
  const objective = db.prepare(`SELECT id FROM objectives WHERE ${owned}`);
  const template = db.prepare(`INSERT INTO workout_templates (user_id, tenant_id, name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)`);
  const item = db.prepare(`INSERT INTO template_exercises (exercise_id, order_index, target_sets, target_reps,
    target_weight, target_duration_seconds, rest_seconds, template_id)
    SELECT ?, ?, ?, ?, ?, ?, ?, id FROM workout_templates WHERE ${owned}`);

  function routines({ user, tenant }: Owner, plan: Plan, at: string) {
    const ids = new Map<string, number>();
    for (const routine of plan.new_routines) {
      if (ids.has(routine.key) || !routine.exercises.length)
        throw new HTTPException(422, { message: 'Invalid new routine' });
      const id = Number(template.run(user, tenant, routine.name.trim(), at, at).lastInsertRowid);
      ids.set(routine.key, id);
      for (const [index, e] of routine.exercises.entries()) {
        if (!exercise.get(user, tenant, e.exercise_id))
          throw new HTTPException(400, { message: 'Unknown exercise_id(s) in routine' });
        item.run(
          e.exercise_id,
          index,
          e.sets ?? null,
          e.reps ?? null,
          e.weight ?? null,
          e.duration_seconds ?? null,
          e.rest_seconds ?? null,
          user,
          tenant,
          id,
        );
      }
    }
    for (const phase of plan.phases) {
      if (phase.objective_id != null && !objective.get(user, tenant, phase.objective_id))
        throw new HTTPException(422, { message: 'Unknown objective' });
      for (const entry of [...phase.schedule, ...phase.progressions]) {
        if (entry.routine_key != null && !ids.has(entry.routine_key))
          throw new HTTPException(422, { message: 'Unknown routine key' });
      }
    }
    return rewriteRoutineRefs(plan, ids);
  }

  const active = db.prepare("SELECT id FROM programs WHERE user_id = ? AND tenant_id = ? AND status = 'active'");
  const supersede = db.prepare(`UPDATE programs SET status = 'superseded' WHERE ${owned}`);
  const insert = db.prepare(`INSERT INTO programs (user_id, tenant_id, name, objective_id, goal_text, spec, start_date,
    end_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE programs SET name = coalesce(?, name), spec = ?, start_date = ?, end_date = ?
    WHERE ${owned}`);
  const remove = db.prepare(`DELETE FROM planned_workouts WHERE ${owned}`);
  const add = db.prepare(`INSERT INTO planned_workouts (user_id, tenant_id, program_id, template_id, objective_id,
    scheduled_date, name, week_index, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addExercises = addPlannedExercises(db);
  const audit = db.prepare(`INSERT INTO plan_change_events (user_id, tenant_id, program_id, source, summary, detail,
    created_at) VALUES (?, ?, ?, 'plan_revision', ?, ?, ?)`);
  const Ids = z.array(z.object({ id: z.int() }));

  function save(owner: Owner, body: SaveProgramRequest, id?: number) {
    return transaction(db, () => {
      const { user, tenant } = owner;
      const date = now();
      const today = owner.dayOf(date);
      const at = timestamp(date);
      const prior = id === undefined ? undefined : existing(owner, id, today);
      const spec = routines(owner, body.spec, at);
      const context = read(owner, today);
      const { start_date, end_date, workouts } = materialize(spec, context);
      if (!prior && !workouts.length)
        throw new HTTPException(400, { message: 'Spec produced no workouts (unknown templates?).' });
      for (const phase of spec.phases) {
        for (const entry of [...phase.schedule, ...phase.progressions]) {
          const routine = context.routines.find((r) => r.template_id === entry.template_id);
          if (!routine) throw new HTTPException(422, { message: 'Unknown template' });
          if (!routine.exercises.length) throw new HTTPException(422, { message: 'Template has no exercises' });
          if (
            'exercise_id' in entry &&
            entry.exercise_id != null &&
            !routine.exercises.some((e) => e.exercise_id === entry.exercise_id)
          )
            throw new HTTPException(422, { message: 'Unknown exercise for routine' });
        }
      }
      if (!workouts.length) throw new HTTPException(422, { message: 'Schedule is empty' });
      const future = prior ? workouts.filter(prior.upcoming) : workouts;
      const stored = JSON.stringify(explicitSpec(spec));
      const replacing = id === undefined ? Ids.parse(active.all(user, tenant)) : [];
      const previous = prior?.open ?? replacing.flatMap((p) => history(owner, p.id).open ?? []);
      if (id === undefined) {
        for (const old of replacing) supersede.run(user, tenant, old.id);
        id = Number(
          insert.run(
            user,
            tenant,
            (body.name || spec.name).trim(),
            context.objective?.id ?? null,
            body.goal_text ?? null,
            stored,
            start_date,
            end_date,
            at,
          ).lastInsertRowid,
        );
      } else {
        update.run(body.name ? body.name.trim() : null, stored, start_date, end_date, user, tenant, id);
      }
      for (const w of future) {
        const workout = add.run(
          user,
          tenant,
          id,
          w.template_id,
          w.objective_id,
          w.scheduled_date,
          w.name,
          w.week_index,
          at,
        );
        addExercises(owner, workout.lastInsertRowid, w.exercises);
      }
      // Allocate ids before dropping the old rows, as the Python server does.
      for (const old of previous) remove.run(user, tenant, old.id);
      if (prior) {
        const completed = prior.completed_preserved;
        const summary = `Plan revised: ${completed} completed workout(s) kept, ${future.length} upcoming workout(s) rescheduled.`;
        audit.run(
          user,
          tenant,
          id,
          summary,
          JSON.stringify({ completed_preserved: completed, future_count: future.length }),
          at,
        );
      }
      return detail(owner, id);
    });
  }

  return new Hono<Signed>()
    .post('/coach/workout', async (c) => c.json(await preview(c.var, WorkoutRequest.parse(await json(c.req)))))
    .post('/coach/generate', async (c) => c.json(await preview(c.var, GenerateRequest.parse(await json(c.req)))))
    .post('/coach/programs', async (c) => c.json(save(c.var, SaveProgramRequest.parse(await json(c.req))), 201))
    .post('/coach/programs/:id/modify', async (c) => {
      const program_id = Integer.parse(c.req.param('id'));
      const { message } = ModifyRequest.parse(await json(c.req));
      const today = c.var.dayOf(now());
      const { spec, completed_preserved, upcoming } = existing(c.var, program_id, today);
      if (!spec) throw new HTTPException(400, { message: 'This program has no editable coach spec.' });
      const proposed = await preview(c.var, { message, prior_spec: Plan.parse(spec) }, today, true);
      if (!('planned_workouts' in proposed)) throw new Error('Expected program preview');
      const future_count = proposed.planned_workouts.filter(upcoming).length;
      return c.json(ProgramModifyPreview.parse({ program_id, preview: proposed, completed_preserved, future_count }));
    })
    .put('/coach/programs/:id', async (c) => {
      const id = Integer.parse(c.req.param('id'));
      return c.json(save(c.var, SaveProgramRequest.parse(await json(c.req)), id));
    });
}
