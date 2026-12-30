import { z } from 'zod';
import { Constraint, EpisodeFields } from './limits.ts';
import { SettingsUpdate } from './settings.ts';

const Day = EpisodeFields.shape.onset_date.nullable();
const Kind = z.enum(['dated', 'open_ended']);
// The profile comes from parsed JSON. Keep every key, including those a Zod record strips.
const Profile = z.custom<Record<string, unknown>>(
  (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
);
export const Objective = z.object({
  id: z.int(),
  name: z.string(),
  kind: Kind,
  target_date: Day,
  event_end_date: Day,
  sport: z.string().nullable(),
  demands_profile: Profile.nullable(),
  is_primary: z.boolean(),
  priority: z.int(),
  parent_objective_id: z.int().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Objective = z.infer<typeof Objective>;

const Name = z.string().min(1).trim();
const Integer = SettingsUpdate.shape.default_sets.unwrap().in;
const Flag = SettingsUpdate.shape.timer_sound.unwrap();
export const ObjectiveInput = Objective.omit({ id: true, created_at: true, updated_at: true })
  .extend({
    name: Name,
    priority: Integer,
    is_primary: Flag,
    parent_objective_id: Integer.nullable(),
  })
  .partial()
  .required({ name: true });
export type ObjectiveInput = z.infer<typeof ObjectiveInput>;

export const ObjectiveUpdate = ObjectiveInput.extend({
  name: Name.nullish(),
  kind: Kind.nullish(),
  priority: Integer.nullish(),
  is_primary: Flag.nullish(),
});
export type ObjectiveUpdate = z.infer<typeof ObjectiveUpdate>;

export const ProgramStrategy = z.object({
  program_id: z.int(),
  name: z.string(),
  coach_summary: z.string().nullable(),
});
export type ProgramStrategy = z.infer<typeof ProgramStrategy>;

export const ActiveObjective = z.object({
  objective: Objective.nullable(),
  objectives: Objective.array(),
  milestones: Objective.array(),
  constraints: Constraint.array(),
  active_program: ProgramStrategy.nullable(),
});
export type ActiveObjective = z.infer<typeof ActiveObjective>;
