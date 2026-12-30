import { z } from 'zod';

export const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const Weekday = z.preprocess((value) => {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return weekdays.at(value % 7);
  if (typeof value !== 'string') return value;
  const day = value.trim().toLowerCase();
  return weekdays.find((name) => day === name || day === name.slice(0, 3));
}, z.enum(weekdays));

const Curve = z.object({
  mode: z.string().default('linear'),
  start: z.number(),
  end: z.number(),
  steps: z.int().nullish(),
});

const Target = z
  .object({
    template_id: z.int().nullish(),
    routine_key: z.string().nullish(),
  })
  .refine((t) => (t.template_id == null) !== (t.routine_key == null), 'Expected exactly one routine reference');

const Entry = Target.safeExtend({ weekday: Weekday });
const Progression = Target.safeExtend({
  exercise_id: z.int().nullish(),
  sets: z.int().nullish(),
  reps: Curve.nullish(),
  weight: Curve.nullish(),
  seed_weight: z.number().nullish(),
});

const Routine = z.object({
  key: z.string(),
  name: z.string(),
  exercises: z.array(
    z.object({
      exercise_id: z.int(),
      sets: z.int().nullish(),
      reps: z.int().nullish(),
      weight: z.number().nullish(),
      duration_seconds: z.int().nullish(),
      rest_seconds: z.int().nullish(),
    }),
  ),
});

const Phase = z.object({
  objective_id: z.int().nullish(),
  name: z.string().nullish(),
  start_date: z.iso.date(),
  duration_weeks: z.int().min(1).max(52),
  schedule: z.array(Entry),
  progressions: z.array(Progression).default([]),
  deload_weeks: z.array(z.int()).default([]),
});

const Program = z.object({
  name: z.string(),
  new_routines: z.array(Routine).default([]),
  coach_summary: z.string().default(''),
});

const FlatPlan = Program.extend({
  ...Phase.omit({ objective_id: true, name: true }).shape,
  schedule: Phase.shape.schedule.min(1),
  phases: z.array(z.never()).max(0).optional(),
}).transform(({ name, new_routines, coach_summary, phases: _, ...phase }) => ({
  name,
  new_routines,
  coach_summary,
  phases: [{ ...phase, objective_id: null }],
}));

export const Plan = z.union([Program.extend({ phases: z.array(Phase).min(1) }), FlatPlan]);
export type Plan = z.infer<typeof Plan>;
export type Phase = z.infer<typeof Phase>;

const Exercise = z.object({
  exercise_id: z.int(),
  name: z.string(),
  is_timed: z.boolean(),
});
export const PlanContext = z.object({
  weight_unit: z.enum(['lb', 'kg']),
  exercises: z.array(Exercise),
  routines: z.array(
    z.object({
      template_id: z.int(),
      name: z.string(),
      exercises: z.array(
        Exercise.extend({
          target_sets: z.int().nullish(),
          target_reps: z.int().nullish(),
          target_weight: z.number().nullish(),
          target_duration_seconds: z.int().nullish(),
          rest_seconds: z.int().nullish(),
          last_weight: z.number().nullish(),
        }),
      ),
    }),
  ),
});
export type PlanContext = z.infer<typeof PlanContext>;
