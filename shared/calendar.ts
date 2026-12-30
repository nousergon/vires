import { z } from 'zod';
import { CalendarEntry, Integer, TemplateCreate, TemplateExercise, TemplateUpdate } from './routine.ts';

export { CalendarEntry, TemplateExercise as PlannedExercise } from './routine.ts';

const Link = z.int().nullable();
export const PlannedWorkout = z.object({
  id: z.int(),
  program_id: Link,
  template_id: Link,
  objective_id: CalendarEntry.shape.objective_id,
  scheduled_date: z.iso.date(),
  rescheduled_from: z.iso.date().nullable(),
  name: z.string(),
  notes: z.string().nullable(),
  week_index: Link,
  status: z.string(),
  created_by: z.string(),
  session_id: Link,
  exercises: TemplateExercise.array(),
});
export type PlannedWorkout = z.input<typeof PlannedWorkout>;

export const PlannedWorkoutCreate = TemplateCreate.extend({
  scheduled_date: PlannedWorkout.shape.scheduled_date,
  template_id: Integer.nullish(),
  name: z.string().nullish(),
  exercises: TemplateCreate.shape.exercises.unwrap().nullish(),
});
export type PlannedWorkoutCreate = z.infer<typeof PlannedWorkoutCreate>;

export const PlannedWorkoutUpdate = TemplateUpdate.extend({
  scheduled_date: PlannedWorkout.shape.scheduled_date
    .refine((day) => !day.startsWith('0000-'), 'Invalid year')
    .nullish(),
  status: PlannedWorkout.shape.status.nullish(),
});
export type PlannedWorkoutUpdate = z.infer<typeof PlannedWorkoutUpdate>;

export const ProgramSummary = z.object({
  id: z.int(),
  name: z.string(),
  goal_text: z.string().nullable(),
  coach_summary: z.string().nullable(),
  objective_id: Link,
  start_date: z.iso.date().nullable(),
  end_date: z.iso.date().nullable(),
  status: z.string(),
  planned_count: z.int(),
  completed_count: z.int(),
});
export type ProgramSummary = z.infer<typeof ProgramSummary>;

export const PlanChangeEvent = z.object({
  id: z.int(),
  program_id: Link,
  session_id: Link,
  source: z.string(),
  trigger: z.string().nullable(),
  summary: z.string(),
  detail: z.record(z.string(), z.unknown()).nullable(),
  created_at: z.iso.datetime(),
});
