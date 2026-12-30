import { z } from 'zod';
import { EpisodeFields } from './limits.ts';
import { Integer } from './routine.ts';
import { ActivityDetail, SessionExerciseIn, WorkoutStart } from './workout.ts';

const Terrain = z.enum(['treadmill', 'road', 'trail', 'offtrail', 'snow']);
export type Terrain = z.infer<typeof Terrain>;
const RouteSource = z.enum(['manual', 'route_search', 'route_draw', 'gpx', 'health']);
export type RouteSource = z.infer<typeof RouteSource>;

const Day = EpisodeFields.shape.onset_date;
const Time = z.iso.datetime({ local: true, offset: true }).refine((time) => !time.startsWith('0000'));
const Name = z.string().min(1);
const Rating = Integer.pipe(z.int().min(1).max(10)).nullish();
const NumberInput = SessionExerciseIn.shape.target_weight.unwrap().unwrap();
const Distance = NumberInput.pipe(z.number().nonnegative()).nullable();
const Weight = NumberInput.pipe(z.number().positive()).nullable();

// Route and load measurements arrive in the account's display units.
const fields = ActivityDetail.shape;
export const ActivityFields = z.object({
  template_key: fields.template_key,
  duration_s: Integer.pipe(z.int().nonnegative()).nullable(),
  regions: fields.regions,
  intensity: fields.intensity,
  distance: Distance,
  elevation_gain: Distance,
  terrain: Terrain,
  source: RouteSource,
  pack_weight: Weight,
  bodyweight: Weight,
  sport: fields.sport,
  recurrence: fields.recurrence,
  event_end_date: Day.nullable(),
  objective_id: Integer.nullable(),
});

function consistent(body: z.infer<typeof Update>, ctx: z.RefinementCtx) {
  if (body.pack_weight != null && body.bodyweight == null)
    ctx.addIssue({ code: 'custom', message: 'bodyweight is required when pack_weight is given' });
  if (body.recurrence === 'weekly' && body.event_end_date != null)
    ctx.addIssue({ code: 'custom', message: 'event_end_date is not supported for a weekly recurrence' });
}

export const endDateError = 'event_end_date must be on or after the start date';
export const ActivityLogInput = ActivityFields.partial()
  .extend({
    name: Name,
    started_at: Time.nullish(),
  })
  .superRefine(consistent)
  .refine(
    ({ started_at, event_end_date }) => !started_at || !event_end_date || event_end_date >= started_at.slice(0, 10),
    endDateError,
  );
export type ActivityLogInput = z.infer<typeof ActivityLogInput>;

const Update = ActivityFields.partial().extend({
  name: Name.nullish(),
  started_at: Time.nullish(),
  ended_at: Time.nullish(),
  notes: z.string().nullish(),
  tags: WorkoutStart.shape.tags,
  energy_level: Rating,
  workout_intensity: Rating,
  challenge_level: Rating,
  regions: fields.regions.nullish(),
  intensity: fields.intensity.nullish(),
  terrain: Terrain.nullish(),
  source: RouteSource.nullish(),
  recurrence: fields.recurrence.nullish(),
});
export const WorkoutSessionUpdate = Update.superRefine(consistent);
export type WorkoutSessionUpdate = z.infer<typeof WorkoutSessionUpdate>;

export const MaterializeOccurrence = z.object({ occurrence_date: Day });
export type MaterializeOccurrence = z.infer<typeof MaterializeOccurrence>;
