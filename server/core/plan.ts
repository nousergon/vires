import { type Phase, type Plan, type PlanContext, weekdays } from '../../shared/plan.ts';

type Progression = Phase['progressions'][number];
type Exercise = PlanContext['routines'][number]['exercises'][number];

export function rewriteRoutineRefs(plan: Plan, ids: ReadonlyMap<string, number>): Plan {
  function resolve<T extends Pick<Progression, 'routine_key' | 'template_id'>>(entry: T) {
    if (entry.routine_key == null) return entry;
    const template_id = ids.get(entry.routine_key);
    if (template_id === undefined) throw new Error('Unknown routine key');
    return { ...entry, template_id, routine_key: null };
  }
  return {
    ...plan,
    new_routines: [],
    phases: plan.phases.map((phase) => ({
      ...phase,
      schedule: phase.schedule.map(resolve),
      progressions: phase.progressions.map(resolve),
    })),
  };
}

function synthesizeRoutines(plan: Plan, context: PlanContext) {
  const routines = new Map(context.routines.map((r) => [r.template_id, r]));
  const ids = new Map<string, number>();
  for (const [index, routine] of plan.new_routines.entries()) {
    const template_id = -(index + 1);
    ids.set(routine.key, template_id);
    routines.set(template_id, {
      template_id,
      name: routine.name,
      exercises: routine.exercises.map((e) => {
        const meta = context.exercises.find((m) => m.exercise_id === e.exercise_id);
        return {
          exercise_id: e.exercise_id,
          name: meta?.name ?? `#${e.exercise_id}`,
          is_timed: meta?.is_timed ?? false,
          target_sets: e.sets,
          target_reps: e.reps,
          target_weight: e.weight,
          target_duration_seconds: e.duration_seconds,
          rest_seconds: e.rest_seconds,
        };
      }),
    });
  }
  return { phases: rewriteRoutineRefs(plan, ids).phases, routines };
}

function roundEven(value: number) {
  const lower = Math.floor(value);
  return value - lower === 0.5 && lower % 2 === 0 ? lower : Math.round(value);
}

function interpolate(curve: NonNullable<Progression['weight']>, fraction: number) {
  if (curve.mode === 'constant') return curve.start;
  if (curve.mode === 'step') {
    const intervals = Math.max(2, curve.steps ?? 2) - 1;
    fraction = roundEven(fraction * intervals) / intervals;
  }
  return curve.start + (curve.end - curve.start) * fraction;
}

function weight(e: Exercise, rule: Progression | undefined, fraction: number, plate: number, deload: boolean) {
  const seed = rule?.seed_weight ?? e.target_weight ?? e.last_weight;
  let value = seed;
  if (rule?.weight) {
    const target = interpolate(rule.weight, fraction);
    if (rule.weight.mode === 'percent_of_start') {
      if (seed == null) return null;
      value = seed * target;
    } else value = target;
  }
  if (value == null) return null;
  const rounded = roundEven(value / plate) * plate;
  return deload ? roundEven((rounded * 0.9) / plate) * plate : rounded;
}

function exercisesForWeek(
  exercises: Exercise[],
  rules: Progression[],
  fraction: number,
  plate: number,
  deload: boolean,
) {
  return exercises.map((e, order_index) => {
    const rule = rules.findLast((p) => p.exercise_id === e.exercise_id) ?? rules.findLast((p) => p.exercise_id == null);
    const targets = {
      exercise_id: e.exercise_id,
      exercise_name: e.name,
      order_index,
      target_sets: rule?.sets || (e.target_sets ?? null),
      rest_seconds: e.rest_seconds ?? null,
      notes: deload ? 'Deload' : null,
    };
    if (e.is_timed)
      return {
        ...targets,
        target_duration_seconds: e.target_duration_seconds ?? null,
        target_reps: null,
        target_weight: null,
      };
    return {
      ...targets,
      target_duration_seconds: null,
      target_reps: rule?.reps ? Math.max(1, roundEven(interpolate(rule.reps, fraction))) : (e.target_reps ?? null),
      target_weight: weight(e, rule, fraction, plate, deload),
    };
  });
}

const day = 86_400_000;
const week = 7 * day;

export function materialize(plan: Plan, context: PlanContext) {
  const { phases, routines } = synthesizeRoutines(plan, context);
  const plate = context.weight_unit === 'kg' ? 1.25 : 2.5;
  const start = Math.min(...phases.map((p) => Date.parse(p.start_date)));
  let end = start;
  const workouts = [];
  for (const phase of phases) {
    const startDate = new Date(phase.start_date);
    const firstDay = (startDate.getUTCDay() + 6) % 7;
    for (const { template_id, weekday } of phase.schedule) {
      if (template_id == null) throw new Error('Unresolved routine');
      const routine = routines.get(template_id);
      const offset = (weekdays.indexOf(weekday) - firstDay + 7) % 7;
      const first = startDate.getTime() + offset * day;
      end = Math.max(end, first + (phase.duration_weeks - 1) * week);
      if (!routine) continue;
      const rules = phase.progressions.filter((p) => p.template_id === template_id);
      for (let i = 0; i < phase.duration_weeks; i++) {
        const fraction = phase.duration_weeks === 1 ? 0 : i / (phase.duration_weeks - 1);
        workouts.push({
          template_id,
          scheduled_date: dateText(first + i * week),
          name: `${routine.name} — Week ${i + 1}`,
          week_index: i + 1,
          objective_id: phase.objective_id ?? null,
          exercises: exercisesForWeek(routine.exercises, rules, fraction, plate, phase.deload_weeks.includes(i + 1)),
        });
      }
    }
  }
  workouts.sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date) || a.template_id - b.template_id);
  return { start_date: dateText(start), end_date: dateText(end), workouts };
}

function dateText(time: number) {
  return new Date(time).toISOString().slice(0, 10);
}
