import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { type GenerateRequest, type WorkoutRequest, WorkoutSpec } from '../../shared/coach.ts';
import { Plan } from '../../shared/plan.ts';
import type { coachContext } from './context.ts';
import { Trace, type TraceError } from './trace.ts';

type Context = ReturnType<ReturnType<typeof coachContext>>;
type Message = { role: 'system' | 'user' | 'assistant'; content: string };
const schemaForModel = z.toJSONSchema(Plan.options[0]);
const workoutSchema = z.toJSONSchema(WorkoutSpec);
export type AskModel = {
  tracesPath?: string | undefined;
  (
    messages: Message[],
    schema: typeof schemaForModel | typeof workoutSchema,
    kind: 'plan' | 'workout',
    trace?: Trace,
  ): Promise<unknown>;
};

export function unavailable() {
  return new HTTPException(503, { message: 'The coach is not available' });
}

// The built server lives in api/server, beside the Python services.
const prompts = join(
  import.meta.dirname,
  import.meta.filename.endsWith('.ts') ? '../../api' : '..',
  'services/coach/prompts',
);

async function instructions(override: string | undefined) {
  for (const path of [override, join(prompts, 'coach_system.txt'), join(prompts, 'coach_system.example.txt')]) {
    if (!path) continue;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path)).trim();
      if (text) return text;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw unavailable();
    }
  }
  throw unavailable();
}

function contextBlock(context: Context, date: Date) {
  const today = date.toISOString().slice(0, 10);
  const days = (day: string) => (Date.parse(day) - Date.parse(today)) / 86_400_000;
  const weeks = (day: string) => Math.max(0, Math.floor(days(day) / 7));
  function peak({ id, name, target_date, event_end_date, sport }: Context['timeline'][number]) {
    return {
      objective_id: id,
      name,
      target_date,
      event_end_date,
      sport,
      weeks_until_target: target_date ? weeks(target_date) : null,
    };
  }
  const { objective, timeline, constraints, events, recent_activities, ailments, preferred_weekdays } = context;
  const goal = {
    objective: objective
      ? {
          ...peak(objective),
          kind: objective.kind,
          demands_profile: objective.demands_profile,
          milestones: objective.milestones.map(peak),
        }
      : undefined,
    timeline: timeline.length >= 2 ? timeline.map(peak) : undefined,
    constraints: constraints.length ? constraints : undefined,
    events: events.length
      ? events.map(({ occurrence_date: date, occurrence_end_date: end_date, ...event }) => ({
          ...event,
          date,
          end_date,
          weeks_away: weeks(date),
        }))
      : undefined,
    recent_activities: recent_activities.length
      ? recent_activities.map(({ session_date: date, pack_weight_kg, metabolic_cost_kj: _, ...activity }) => ({
          ...activity,
          date,
          days_ago: -days(date),
          carried_pack_kg: pack_weight_kg ?? undefined,
        }))
      : undefined,
    ailments: ailments.length
      ? ailments.map(({ check_ins, ...episode }) => ({
          ...episode,
          check_ins: check_ins.map(({ check_in_date: date, ...check }) => ({ ...check, date })),
        }))
      : undefined,
  };
  return {
    today,
    planned_workouts: context.planned_workouts,
    today_weekday: (date.getUTCDay() + 6) % 7,
    weight_unit: context.weight_unit,
    preferred_weekdays: preferred_weekdays.length ? preferred_weekdays : undefined,
    templates: context.routines.map(({ exercises, ...routine }) => ({
      ...routine,
      exercises: exercises.map(({ last_weight, ...item }) => ({ ...item, last_logged_weight: last_weight })),
    })),
    exercise_catalog: context.exercises.length ? context.exercises : undefined,
    goal: Object.values(goal).some(Boolean) ? goal : undefined,
  };
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

function problem(plan: Plan | WorkoutSpec, context: Context, allowed: Map<number, boolean>) {
  function checkExercises(items: Plan['new_routines'][number]['exercises']) {
    for (const { exercise_id, reps, duration_seconds } of items) {
      const timed = allowed.get(exercise_id);
      if (timed === undefined)
        return 'exercises' in plan
          ? 'Unknown or blocked exercise_id'
          : `Unknown or blocked exercise_id: ${exercise_id}`;
      if ('exercises' in plan) {
        if (timed && (duration_seconds == null || reps != null))
          return 'Give only duration_seconds for timed exercises';
        if (!timed && (reps == null || duration_seconds != null)) return 'Give only reps for untimed exercises';
      }
    }
  }
  if ('exercises' in plan) {
    if ([...sentences.segment(plan.reason)].length > 2) return WorkoutSpec.shape.reason.description;
    return checkExercises(plan.exercises);
  }
  const templates = new Map(context.routines.map((r) => [r.template_id, r.exercises]));
  const authored = new Map<string, Plan['new_routines'][number]['exercises']>();
  for (const routine of plan.new_routines) {
    if (authored.has(routine.key)) return 'Duplicate routine key';
    if (!routine.exercises.length) return 'New routine has no exercises';
    const issue = checkExercises(routine.exercises);
    if (issue) return issue;
    authored.set(routine.key, routine.exercises);
  }
  if (!plan.phases.some((p) => p.schedule.length)) return 'Schedule is empty';
  for (const phase of plan.phases) {
    for (const entry of [...phase.schedule, ...phase.progressions]) {
      const exercises =
        entry.template_id != null ? templates.get(entry.template_id) : authored.get(entry.routine_key ?? '');
      if (!exercises)
        return entry.template_id != null
          ? `Unknown template_id: ${entry.template_id}`
          : `Undefined routine_key: ${entry.routine_key}`;
      if (!exercises.length) return `Template has no exercises: ${entry.template_id}`;
      for (const { exercise_id } of exercises) {
        if (!allowed.has(exercise_id)) return `Blocked exercise_id: ${exercise_id}`;
      }
      if (
        'exercise_id' in entry &&
        entry.exercise_id != null &&
        !exercises.some((e) => e.exercise_id === entry.exercise_id)
      )
        return `Unknown exercise_id for routine: ${entry.exercise_id}`;
    }
  }
}

export async function ask(
  askModel: AskModel,
  path: string | undefined,
  context: Context,
  today: Date,
  request: GenerateRequest | WorkoutRequest,
) {
  const single = 'date' in request;
  const kind = single ? 'workout' : 'plan';
  const trace = askModel.tracesPath ? new Trace(askModel.tracesPath, kind) : undefined;
  let failure: TraceError | undefined;
  try {
    // Authored routines may also reuse a timed exercise found only in an existing routine.
    const exercises = [...context.exercises, ...context.routines.flatMap((r) => r.exercises)];
    const allowed = new Map(exercises.filter((e) => e.gate !== 'block').map((e) => [e.exercise_id, e.is_timed]));
    const form = single ? WorkoutSpec.transform((spec) => ({ ...spec, date: request.date })) : Plan;
    let system = await instructions(path);
    if (single)
      system += `\n\nFor this request replace the program format and scheduling rules with the supplied single workout schema for ${request.date}. Respect all safety rules and nearby planned workouts. Give reps or, for timed exercises, duration_seconds. Never give a weight, only an optional weight_factor relative to the last working weight.`;
    let content = `CONTEXT:\n${JSON.stringify(contextBlock(context, today))}\n\nREQUEST:\n${request.message}`;
    if (!single && request.prior_spec)
      content += `\n\nREFINEMENT: Apply the request to this plan and return the full updated plan:\n${JSON.stringify(request.prior_spec)}`;
    let messages: Message[] = [
      { role: 'system', content: system },
      { role: 'user', content },
    ];
    for (let attempt = 0; attempt < 2; attempt++) {
      let answer: unknown;
      try {
        answer = await askModel(messages, single ? workoutSchema : schemaForModel, kind, trace);
      } catch (error) {
        if (error instanceof HTTPException && error.status === 503) throw unavailable();
        break;
      }
      const result = form.safeParse(answer);
      // The union alone reports just "Invalid input". Show the fields missing from the requested form.
      const issue = result.success
        ? problem(result.data, context, allowed)
        : single && result.error.issues.some((issue) => issue.code === 'unrecognized_keys')
          ? 'Use only the supplied fields. For weight use only weight_factor.'
          : z.prettifyError(single ? result.error : (Plan.options[0].safeParse(answer).error ?? result.error));
      if (result.success && !issue) return { spec: result.data, exercises };
      if (!attempt)
        messages = [
          ...messages,
          { role: 'assistant', content: single ? 'Invalid workout' : (JSON.stringify(answer) ?? 'null') },
          { role: 'user', content: `Correct the ${kind}: ${issue}` },
        ];
    }
    throw new HTTPException(502, { message: `Coach could not build a ${kind}` });
  } catch (error) {
    failure = error instanceof HTTPException && error.status === 502 ? 'invalid_answer' : 'unavailable';
    throw error;
  } finally {
    await trace?.finish(failure);
  }
}
