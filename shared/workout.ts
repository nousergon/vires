import { z } from 'zod';
import { ExerciseBrief, ExercisePerformance, PerformedSet } from './exercise.ts';
import { CalendarEntry, TemplateExercise } from './routine.ts';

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

export const RecordWindow = z.enum(['all', 'year', 'quarter', 'month']);
export type RecordWindow = z.infer<typeof RecordWindow>;

export const RecordMetric = PerformedSet.pick({ weight: true, reps: true }).extend({
  value: z.number(),
  date: z.iso.date(),
});
export type RecordMetric = z.infer<typeof RecordMetric>;

export const ExerciseRecords = z.object({
  exercise: ExerciseBrief,
  is_timed: ExerciseBrief.shape.is_timed,
  est_1rm: RecordMetric.nullable(),
  heaviest: RecordMetric.nullable(),
  best_set_volume: RecordMetric.nullable(),
  most_reps: RecordMetric.nullable(),
  longest_hold: RecordMetric.nullable(),
});
export type ExerciseRecords = z.infer<typeof ExerciseRecords>;
