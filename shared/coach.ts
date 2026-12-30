import { z } from 'zod';
import { PlannedExercise, PlannedWorkout } from './calendar.ts';
import { Plan, PlanContext } from './plan.ts';

export const GenerateRequest = z.object({
  message: z.string().trim().min(1),
  prior_spec: Plan.nullish(),
});
export type GenerateRequest = z.infer<typeof GenerateRequest>;

const Exercise = PlannedExercise.omit({ id: true, exercise: true }).extend({
  exercise_id: z.int(),
  exercise_name: z.string(),
});
const Workout = PlannedWorkout.pick({ template_id: true, scheduled_date: true, name: true, week_index: true }).extend({
  exercises: Exercise.array(),
});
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
