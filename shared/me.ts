import { z } from 'zod';

/** Who is signed in. */
export const Me = z.object({
  email: z.string().nullable(),
  display_name: z.string().nullable(),
  is_admin: z.boolean(),
});
export type Me = z.infer<typeof Me>;
