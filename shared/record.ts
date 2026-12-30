import { z } from 'zod';
import { ExerciseBrief, PerformedSet } from './exercise.ts';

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
