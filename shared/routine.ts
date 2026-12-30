import { z } from 'zod';
import { ExerciseBrief, ExerciseSuggestion } from './exercise.ts';
import { SettingsUpdate } from './settings.ts';

export const Integer = SettingsUpdate.shape.default_sets.unwrap().in;
const Weight = z.preprocess((value) => {
  if (typeof value === 'boolean') return Number(value);
  if (typeof value !== 'string') return value;
  const text = value.trim().replaceAll(/(?<=\d)_(?=\d)/g, '');
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : value;
}, z.number());
const Item = z.object({
  exercise_id: Integer,
  target_sets: Integer.nullish(),
  target_reps: Integer.nullish(),
  target_weight: Weight.nullish(),
  target_duration_seconds: Integer.nullish(),
  rest_seconds: Integer.nullish(),
  notes: z.string().nullish(),
});
export type TemplateExerciseInput = z.infer<typeof Item>;
export const TemplateCreate = z.object({
  name: z.string().min(1).trim(),
  notes: z.string().nullish(),
  exercises: Item.array().default([]),
});
export type TemplateCreate = z.infer<typeof TemplateCreate>;
export const TemplateUpdate = TemplateCreate.extend({
  name: TemplateCreate.shape.name.nullish(),
  exercises: Item.array().nullish(),
});
export type TemplateUpdate = z.infer<typeof TemplateUpdate>;

export const TemplateExercise = z.object({
  id: z.int(),
  order_index: z.int(),
  exercise: ExerciseBrief,
  target_sets: z.int().nullable(),
  target_reps: z.int().nullable(),
  target_weight: z.number().nullable(),
  target_duration_seconds: z.int().nullable(),
  rest_seconds: z.int().nullable(),
  notes: z.string().nullable(),
});
export type TemplateExercise = z.infer<typeof TemplateExercise>;
const SwapFeedback = ExerciseSuggestion.omit({ exercise: true }).extend({
  from_exercise: ExerciseBrief,
  to_exercise: ExerciseBrief,
  verdict: ExerciseSuggestion.shape.verdict.or(z.literal('different_stimulus')),
});
export type SwapFeedback = z.infer<typeof SwapFeedback>;
const Fields = z.object({
  id: z.int(),
  name: z.string(),
  notes: z.string().nullable(),
  updated_at: z.iso.datetime(),
});
export const TemplateSummary = Fields.extend({ exercise_count: z.int() });
export type TemplateSummary = z.infer<typeof TemplateSummary>;
export const Template = Fields.extend({
  created_at: z.iso.datetime(),
  exercises: TemplateExercise.array(),
  swap_feedback: SwapFeedback.array(),
});
export type Template = z.infer<typeof Template>;

const Link = z.int().nullable().default(null);
export const CalendarEntry = z.object({
  kind: z.enum(['session', 'planned', 'objective', 'objective_block', 'ailment']),
  date: z.iso.date(),
  id: z.int(),
  name: z.string().nullable(),
  status: z.string(),
  program_id: Link,
  template_id: Link,
  objective_id: Link,
  objective_name: z.string().nullable().default(null),
  exercise_count: z.int(),
  session_id: Link,
  rescheduled_from: z.iso.date().nullable().default(null),
  session_type: z.enum(['strength', 'activity']).nullable().default(null),
  virtual: z.boolean().default(false),
});
export type CalendarEntry = z.input<typeof CalendarEntry>;
