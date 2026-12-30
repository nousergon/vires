import { z } from 'zod';
import { PlannedWorkout, ProgramSummary } from './calendar.ts';
import { GenerateRequest, ProgramPreview } from './coach.ts';
import { Plan } from './plan.ts';

export const SaveProgramRequest = z.object({
  spec: Plan,
  name: z.string().nullish(),
  goal_text: z.string().nullish(),
});
export type SaveProgramRequest = z.infer<typeof SaveProgramRequest>;

export const ModifyRequest = GenerateRequest.pick({ message: true });

export const ProgramModifyPreview = z.object({
  program_id: z.int(),
  preview: ProgramPreview,
  completed_preserved: z.int(),
  future_count: z.int(),
});
export type ProgramModifyPreview = z.input<typeof ProgramModifyPreview>;

export const Program = ProgramSummary.omit({ planned_count: true, completed_count: true }).extend({
  notes: z.string().nullable(),
  created_at: z.iso.datetime(),
  planned_workouts: PlannedWorkout.array(),
});
export type SavedProgram = Pick<z.infer<typeof Program>, 'id' | 'name'>;
