import { z } from 'zod';

const flag = z.stringbool().default(false);

/** The variables that the Python server reads too, so both start from the same settings. */
const Environment = z.object({
  VIRES_DATABASE_URL: z.templateLiteral(['sqlite:///', z.string().min(1)]).default('sqlite:///./vires.db'),
  VIRES_WEB_DIST_DIR: z.string().default('web/dist'),
  VIRES_AUTH_BASE_URL: z.url().default('https://auth.nousergon.ai'),
  VIRES_AUTH_JWT_AUDIENCE: z.string().optional(),
  /** Only on a developer's own computer: every request is the invented user. */
  VIRES_DEV_AUTH_BYPASS: flag,
  VIRES_DEV_USER_ID: z.string().default('dev-user'),
  VIRES_PORT: z.coerce.number().int().default(8000),
});

export type Config = {
  databaseFile: string;
  webFolder: string;
  auth: { url: string; audience: string };
  /** Set when sign-in is skipped. */
  devUser: string | undefined;
  port: number;
};

export function readConfig(env: Record<string, string | undefined>): Config {
  const read = Environment.parse(env);
  return {
    databaseFile: read.VIRES_DATABASE_URL.slice('sqlite:///'.length),
    webFolder: read.VIRES_WEB_DIST_DIR,
    auth: { url: read.VIRES_AUTH_BASE_URL, audience: read.VIRES_AUTH_JWT_AUDIENCE ?? read.VIRES_AUTH_BASE_URL },
    devUser: read.VIRES_DEV_AUTH_BYPASS ? read.VIRES_DEV_USER_ID : undefined,
    port: read.VIRES_PORT,
  };
}
