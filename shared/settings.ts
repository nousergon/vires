import { z } from 'zod';
import { weekdays } from './plan.ts';

const Count = z.int().min(1).max(100);
export const Settings = z.object({
  weight_unit: z.enum(['lb', 'kg']),
  default_rest_seconds: z.int().min(0).max(3600),
  default_sets: Count,
  default_reps: Count,
  timer_sound: z.boolean(),
  timer_vibration: z.boolean(),
  timer_notification: z.boolean(),
  timer_keep_awake: z.boolean(),
  preferred_weekdays: z.array(z.enum(weekdays)),
});
export type Settings = z.infer<typeof Settings>;
export type WeightUnit = Settings['weight_unit'];
export type Weekday = Settings['preferred_weekdays'][number];

// Pydantic also accepts integer strings and the usual spellings of booleans on input.
const Integer = z.preprocess((value) => {
  if (typeof value === 'boolean') return Number(value);
  if (typeof value === 'string' && /^[+-]?\d(?:_?\d)*(?:\.0+)?$/.test(value.trim()))
    return Number(value.replaceAll('_', ''));
  return value;
}, z.int());
const Flag = z.union([
  z.boolean(),
  z.literal([0, 1]).transform(Boolean),
  z.stringbool({ truthy: ['1', 'on', 't', 'true', 'y', 'yes'], falsy: ['0', 'off', 'f', 'false', 'n', 'no'] }),
]);

export const SettingsUpdate = Settings.extend({
  default_rest_seconds: Integer.pipe(Settings.shape.default_rest_seconds),
  default_sets: Integer.pipe(Count),
  default_reps: Integer.pipe(Count),
  timer_sound: Flag,
  timer_vibration: Flag,
  timer_notification: Flag,
  timer_keep_awake: Flag,
}).partial();
