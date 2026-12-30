import { z } from 'zod';
import { SettingsUpdate } from './settings.ts';

const Text = z.string().nullable();
const Muscles = z.array(z.string());
export const ExerciseBrief = z.object({
  id: z.int(),
  name: z.string().min(1),
  primary_muscles: Muscles,
  equipment: Text,
  is_timed: z.boolean(),
  movement_pattern: Text,
});
export type ExerciseBrief = z.infer<typeof ExerciseBrief>;

export const Exercise = ExerciseBrief.extend({
  secondary_muscles: Muscles,
  mechanic: Text,
  category: Text,
  description: Text,
  provenance: z.string().min(1),
  aliases: z.array(z.string()),
});
export type Exercise = z.infer<typeof Exercise>;

export const ExerciseCreate = z.object({
  name: z.string().trim().pipe(ExerciseBrief.shape.name),
  primary_muscles: Muscles.default([]),
  secondary_muscles: Muscles.default([]),
  equipment: Text.default(null),
  mechanic: Text.default(null),
  category: Text.default(null),
  description: Text.default(null),
  force: SettingsUpdate.shape.timer_sound.unwrap().default(false),
});
export type ExerciseCreate = z.infer<typeof ExerciseCreate>;
export type ExerciseInput = z.input<typeof ExerciseCreate>;
export const AliasCreate = z.object({ alias_text: z.string().min(1).trim() });

export const CreateResult = z.object({
  created: z.boolean(),
  reason: z.enum(['created', 'exact']),
  exercise: Exercise.nullable(),
  duplicate_of: Exercise.nullable(),
  similar_to: Exercise.nullable(),
  similar_to_similarity: z.number().nullable(),
});
export type CreateResult = z.infer<typeof CreateResult>;

export const ExerciseSuggestion = z.object({
  exercise: ExerciseBrief,
  verdict: z.enum(['equivalent', 'comparable']),
  same_pattern: z.boolean(),
  muscle_overlap: z.number(),
  equipment_changed: z.boolean(),
  rationale: z.string(),
});
export type ExerciseSuggestion = z.infer<typeof ExerciseSuggestion>;

export const PerformedSet = z.object({
  set_number: z.int(),
  reps: z.int().nullable(),
  weight: z.number().nullable(),
  rpe: z.number().nullable(),
  duration_seconds: z.int().nullable(),
  is_warmup: z.boolean(),
});
export type PerformedSet = z.infer<typeof PerformedSet>;

export const ExercisePerformance = z.object({
  session_id: z.int(),
  session_name: Text,
  date: z.iso.datetime(),
  sets: z.array(PerformedSet),
});
export type ExercisePerformance = z.infer<typeof ExercisePerformance>;
