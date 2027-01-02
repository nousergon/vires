import { z } from 'zod';
import { ExercisePerformance, PerformedSet } from './exercise.ts';
import { CalendarEntry, Integer, TemplateCreate, TemplateExercise } from './routine.ts';
import { SettingsUpdate } from './settings.ts';

export const WorkoutStart = z.object({
  template_id: Integer.nullish(),
  name: z.string().nullish(),
  tags: z.string().array().nullish(),
});
export type WorkoutStart = z.infer<typeof WorkoutStart>;

const Rating = Integer.pipe(z.int().min(1).max(10)).nullish();
export const WorkoutFinish = z.object({
  energy_level: Rating,
  workout_intensity: Rating,
  challenge_level: Rating,
});
export type WorkoutFinish = z.infer<typeof WorkoutFinish>;

export const SessionExerciseIn = TemplateCreate.shape.exercises.unwrap().element;
export type SessionExerciseIn = z.infer<typeof SessionExerciseIn>;
export const SessionExerciseUpdate = SessionExerciseIn.omit({ exercise_id: true }).extend({
  order_index: Integer.optional(),
});
export type SessionExerciseUpdate = z.infer<typeof SessionExerciseUpdate>;
export const SessionExerciseReorder = z.object({ exercise_ids: Integer.array().min(1) });
export type SessionExerciseReorder = z.infer<typeof SessionExerciseReorder>;
export const SessionExerciseReplace = SessionExerciseIn.pick({ exercise_id: true });
export type SessionExerciseReplace = z.infer<typeof SessionExerciseReplace>;

const Flag = SettingsUpdate.shape.timer_sound.unwrap();
const MeasurementInput = SessionExerciseIn.shape.target_weight;
export const SetUpdate = z.object({
  reps: Integer.nullish(),
  weight: MeasurementInput,
  rpe: MeasurementInput,
  duration_seconds: Integer.nullish(),
  is_warmup: Flag.optional(),
  done: Flag.nullish(),
  /** The set that the change is for. It is only compared, never saved. */
  client_uuid: z.string().nullish(),
});
export type SetUpdate = z.infer<typeof SetUpdate>;
export const SetIn = SetUpdate.extend({
  set_number: Integer.nullish(),
  done: Flag.optional(),
  /** The new set's identity. Sending it again adds no second set. */
  client_uuid: z.string().nullish(),
});
export type SetIn = z.infer<typeof SetIn>;

export const SetEntry = PerformedSet.extend({
  id: z.int(),
  completed_at: z.iso.datetime().nullable(),
  client_uuid: z.string().nullable().default(null),
});
export type SetEntry = z.input<typeof SetEntry>;

export const SessionExercise = TemplateExercise.extend({
  sets: SetEntry.array(),
  previous_performance: ExercisePerformance.nullable(),
});
export type SessionExercise = z.input<typeof SessionExercise>;

export const ActivityTemplate = z.object({
  key: z.string(),
  label: z.string(),
  regions: z.enum(['legs', 'upper', 'full', 'core', 'none']),
  intensity: z.enum(['light', 'moderate', 'hard']),
  route_capable: z.boolean(),
});
export type ActivityTemplate = z.infer<typeof ActivityTemplate>;
export type LoadRegions = ActivityTemplate['regions'];
export type LoadIntensity = ActivityTemplate['intensity'];

// The server returns route measurements in SI units.
const Measurement = z.number().nullable();
export const ActivityDetail = ActivityTemplate.pick({ regions: true, intensity: true }).extend({
  template_key: z.string(),
  duration_s: z.int().nullable(),
  pack_weight_kg: Measurement,
  bodyweight_kg: Measurement,
  distance_m: Measurement,
  elevation_gain_m: Measurement,
  terrain: z.string(),
  metabolic_cost_kj: Measurement,
  source: z.string(),
  sport: z.string().nullable(),
  event_end_date: z.iso.date().nullable(),
  recurrence: z.enum(['none', 'weekly']),
  objective_id: z.int().nullable(),
});
export type ActivityDetail = z.infer<typeof ActivityDetail>;
export type Recurrence = ActivityDetail['recurrence'];

const Fields = z.object({
  id: z.int(),
  session_type: CalendarEntry.shape.session_type.unwrap().unwrap(),
  name: z.string().nullable(),
  started_at: z.iso.datetime(),
  ended_at: z.iso.datetime().nullable(),
  tags: z.string().array(),
  energy_level: z.int().nullable(),
  workout_intensity: z.int().nullable(),
  challenge_level: z.int().nullable(),
  activity: ActivityDetail.nullable(),
});
export const WorkoutSummary = Fields.extend({
  exercise_count: z.int(),
  set_count: z.int(),
  total_volume: z.number(),
});
export type WorkoutSummary = z.infer<typeof WorkoutSummary>;
export type SessionType = WorkoutSummary['session_type'];

export const WorkoutSession = Fields.extend({
  notes: z.string().nullable(),
  template_id: z.int().nullable(),
  exercises: SessionExercise.array(),
  recurrence_source_id: z.int().nullable(),
});
export type WorkoutSession = z.input<typeof WorkoutSession>;
