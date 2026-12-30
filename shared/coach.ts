import { z } from 'zod';
import { PlannedExercise, PlannedWorkout } from './calendar.ts';
import { Plan, PlanContext } from './plan.ts';

export const GenerateRequest = z.object({
  message: z.string().trim().min(1),
  prior_spec: Plan.nullish(),
});
export type GenerateRequest = z.infer<typeof GenerateRequest>;

export const WorkoutRequest = GenerateRequest.pick({ message: true }).extend({ date: z.iso.date() });
export type WorkoutRequest = z.infer<typeof WorkoutRequest>;

export const WorkoutSpec = z.strictObject({
  name: z.string().trim().min(1),
  reason: z.string().trim().min(1).describe('Explain the choice in one or two sentences.'),
  exercises: z
    .array(
      z.strictObject({
        exercise_id: z.int(),
        sets: z.int().positive(),
        reps: z.int().positive().nullish(),
        duration_seconds: z.int().positive().nullish(),
        rest_seconds: z.int().nonnegative(),
        weight_factor: z.number().min(0.5).max(1.05).nullish(),
      }),
    )
    .min(1),
});
export type WorkoutSpec = z.infer<typeof WorkoutSpec>;

const Exercise = PlannedExercise.omit({ id: true, exercise: true }).extend({
  exercise_id: z.int(),
  exercise_name: z.string(),
});
const Workout = PlannedWorkout.pick({ template_id: true, scheduled_date: true, name: true, week_index: true }).extend({
  exercises: Exercise.array(),
});
export const WorkoutPreview = Workout.pick({ name: true, scheduled_date: true, exercises: true }).extend({
  reason: WorkoutSpec.shape.reason,
  weight_unit: PlanContext.shape.weight_unit,
});
export type WorkoutPreview = z.infer<typeof WorkoutPreview>;

const Created = z.object({ key: z.string(), name: z.string(), exercise_names: z.string().array() });

export const ProgramPreview = z.object({
  name: z.string(),
  coach_summary: z.string(),
  start_date: z.iso.date(),
  end_date: z.iso.date(),
  weight_unit: PlanContext.shape.weight_unit,
  spec: Plan,
  planned_workouts: Workout.array(),
  created_routines: Created.array(),
});

// The screens also receive flat plans from the Python server and send them back unchanged.
export type ProgramSpec = z.input<typeof Plan>;
export type ProgramPreview = z.input<typeof ProgramPreview>;
export type PlannedWorkoutPreview = z.infer<typeof Workout>;
export type PlannedExercisePreview = z.infer<typeof Exercise>;
export type CreatedRoutinePreview = z.infer<typeof Created>;
