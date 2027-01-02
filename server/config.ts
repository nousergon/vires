import { isAbsolute } from 'node:path';
import { z } from 'zod';

/** Why the server can't start, in words of ours that the log may show. */
export class CannotStart extends Error {}

/** Server settings, including those shared with Python. */
const Environment = z.object({
  VIRES_DATABASE_URL: z.templateLiteral(['sqlite:///', z.string().min(1)]).default('sqlite:///./vires.db'),
  VIRES_AUTH_BASE_URL: z.url().optional(),
  VIRES_AUTH_JWT_AUDIENCE: z.string().min(1).optional(),
  VIRES_AUTH_JWKS_CACHE_SECONDS: z.coerce.number().int().positive().default(300),
  /** Only on a developer's own computer: every request is the invented user. */
  VIRES_DEV_AUTH_BYPASS: z.stringbool().default(false),
  VIRES_DEV_USER_ID: z.string().min(1).default('dev-user'),
  VIRES_TRACES_PATH: z.string().refine(isAbsolute).optional(),
  VIRES_COACH_PROMPT_PATH: z.string().optional(),
  /** Whether a finished workout adapts the plan. The words are the ones that Python's settings take. */
  VIRES_AUTOREGULATION_ENABLED: z
    .stringbool({ truthy: ['1', 'true', 't', 'yes', 'y', 'on'], falsy: ['0', 'false', 'f', 'no', 'n', 'off'] })
    .default(true),
  VIRES_ROUTER_URL: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() || undefined : value),
    z
      .url({ protocol: /^https?$/, normalize: true })
      .refine((value) => {
        const url = URL.parse(value);
        return url && !url.username && !url.password && !value.includes('?') && !value.includes('#');
      })
      .optional(),
  ),
  VIRES_ROUTER_GROUP: z.string().trim().optional(),
  VIRES_ROUTER_KEY_FILE: z.string().optional(),
  VIRES_PORT: z.coerce.number().int().min(1).max(65535).default(8000),
});

/** The shared sign-in service, and how long its public keys are kept. */
export type SignInService = { url: string; audience: string; keySeconds: number };

export type Config = {
  databaseFile: string;
  signIn: SignInService | { skippedAs: string };
  tracesPath: string | undefined;
  coachPromptPath: string | undefined;
  autoregulation: boolean;
  router: { url: string; group: string; keyFile: string } | undefined;
  port: number;
};

export function readConfig(env: Record<string, string | undefined>): Config {
  const { data: read, error } = Environment.safeParse(env);
  if (error) throw new CannotStart(`Not usable: ${error.issues.map(({ path }) => path.join('.')).join(', ')}`);
  const { VIRES_ROUTER_URL: url, VIRES_ROUTER_GROUP: group, VIRES_ROUTER_KEY_FILE: keyFile } = read;
  return {
    router: url && group && keyFile ? { url, group, keyFile } : undefined,
    databaseFile: read.VIRES_DATABASE_URL.slice('sqlite:///'.length),
    signIn: signIn(read),
    tracesPath: read.VIRES_TRACES_PATH,
    coachPromptPath: read.VIRES_COACH_PROMPT_PATH,
    autoregulation: read.VIRES_AUTOREGULATION_ENABLED,
    port: read.VIRES_PORT,
  };
}

function signIn(read: z.infer<typeof Environment>): Config['signIn'] {
  if (read.VIRES_DEV_AUTH_BYPASS) return { skippedAs: read.VIRES_DEV_USER_ID };
  const url = read.VIRES_AUTH_BASE_URL;
  if (!url) throw new CannotStart('VIRES_AUTH_BASE_URL is missing: the address of the sign-in service');
  return { url, audience: read.VIRES_AUTH_JWT_AUDIENCE ?? url, keySeconds: read.VIRES_AUTH_JWKS_CACHE_SECONDS };
}
