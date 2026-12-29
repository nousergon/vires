import { z } from 'zod';
import { CannotStart } from './log.ts';

/** The variables that the Python server reads too, so both start from the same settings. */
const Environment = z.object({
  VIRES_DATABASE_URL: z.templateLiteral(['sqlite:///', z.string().min(1)]).default('sqlite:///./vires.db'),
  VIRES_WEB_DIST_DIR: z.string().default('web/dist'),
  VIRES_AUTH_BASE_URL: z.url().optional(),
  VIRES_AUTH_JWT_AUDIENCE: z.string().optional(),
  VIRES_AUTH_JWKS_CACHE_SECONDS: z.coerce.number().int().positive().default(300),
  /** Only on a developer's own computer: every request is the invented user. */
  VIRES_DEV_AUTH_BYPASS: z.stringbool().default(false),
  VIRES_DEV_USER_ID: z.string().default('dev-user'),
  VIRES_PORT: z.coerce.number().int().default(8000),
});

/** The shared sign-in service, and how long its public keys are kept. */
export type SignInService = { url: string; audience: string; keySeconds: number };

export type Config = {
  databaseFile: string;
  webFolder: string;
  signIn: SignInService | { skippedAs: string };
  port: number;
};

export function readConfig(env: Record<string, string | undefined>): Config {
  const { data: read, error } = Environment.safeParse(env);
  if (error) throw new CannotStart(`Not usable: ${error.issues.map(({ path }) => path.join('.')).join(', ')}`);
  return {
    databaseFile: read.VIRES_DATABASE_URL.slice('sqlite:///'.length),
    webFolder: read.VIRES_WEB_DIST_DIR,
    signIn: signIn(read),
    port: read.VIRES_PORT,
  };
}

function signIn(read: z.infer<typeof Environment>): Config['signIn'] {
  if (read.VIRES_DEV_AUTH_BYPASS) return { skippedAs: read.VIRES_DEV_USER_ID };
  const url = read.VIRES_AUTH_BASE_URL;
  if (!url) throw new CannotStart('VIRES_AUTH_BASE_URL is missing: the address of the sign-in service');
  return { url, audience: read.VIRES_AUTH_JWT_AUDIENCE ?? url, keySeconds: read.VIRES_AUTH_JWKS_CACHE_SECONDS };
}
