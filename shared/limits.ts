import { z } from 'zod';
import { SettingsUpdate } from './settings.ts';

const Label = z.string().min(1).trim();
const Kind = z.enum(['injury', 'schedule', 'equipment']);
const Status = z.enum(['active', 'improving', 'resolved']);
const Severity = z.int().min(0).max(10);
const Day = z.iso.date().refine((day) => !day.startsWith('0000'));
const Text = z.string().nullable();
const Created = { id: z.int(), created_at: z.iso.datetime() };
const Updated = { ...Created, updated_at: z.iso.datetime(), label: z.string() };

export const Constraint = z.object({
  ...Updated,
  kind: Kind,
  directives: Text,
  defer_to_professional: z.boolean(),
  is_active: z.boolean(),
});
export type Constraint = z.infer<typeof Constraint>;

// Reuse the Pydantic input conversions before the settings-specific bounds.
const Flag = SettingsUpdate.shape.timer_sound.unwrap();
const Score = SettingsUpdate.shape.default_sets.unwrap().in.pipe(Severity);
export const ConstraintInput = z.object({
  kind: Kind,
  label: Label,
  directives: Text.optional(),
  defer_to_professional: Flag.nullish(),
  is_active: Flag.optional(),
});
export type ConstraintInput = z.infer<typeof ConstraintInput>;
export const ConstraintUpdate = ConstraintInput.extend({
  kind: Kind.nullish(),
  label: Label.nullish(),
  is_active: Flag.nullish(),
});
export type ConstraintUpdate = z.infer<typeof ConstraintUpdate>;

export const AilmentCheckIn = z.object({
  ...Created,
  ailment_id: z.int(),
  check_in_date: Day,
  severity: Severity,
  note: Text,
});
export type AilmentCheckIn = z.infer<typeof AilmentCheckIn>;
export const EpisodeFields = z.object({
  ...Updated,
  onset_date: Day,
  notes: Text,
  status: Status,
  resolved_at: Day.nullable(),
});
export const AilmentEpisode = EpisodeFields.extend({
  latest_severity: Severity.nullable(),
  latest_check_in_date: Day.nullable(),
  check_ins: z.array(AilmentCheckIn),
});
export type AilmentEpisode = z.infer<typeof AilmentEpisode>;
export const PendingAilmentCheckIn = z.object({
  ailment: AilmentEpisode,
  last_severity: Severity.nullable(),
  last_check_in_date: Day.nullable(),
});
export type PendingAilmentCheckIn = z.infer<typeof PendingAilmentCheckIn>;

export const CheckInInput = z.object({ severity: Score, check_in_date: Day.nullish(), note: Text.optional() });
export type CheckInInput = z.infer<typeof CheckInInput>;
export const AilmentInput = z.object({
  label: Label,
  onset_date: Day.nullish(),
  notes: Text.optional(),
  initial_severity: Score.nullish(),
});
export type AilmentInput = z.infer<typeof AilmentInput>;
export const AilmentUpdate = z.object({ label: Label.nullish(), notes: Text.optional(), status: Status.nullish() });
export type AilmentUpdate = z.infer<typeof AilmentUpdate>;
