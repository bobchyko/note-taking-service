/**
 * Application configuration.
 *
 * Environment variables are read and validated once, at startup, and passed around as a typed
 * object. A bad value therefore stops the process immediately with a clear message, instead of
 * failing on the first request that needs it. Nothing else in src/ reads `process.env`.
 */
import { z } from 'zod';

/** Upper bound of `setTimeout`, which the rate limiter's in-memory store relies on. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PORT: z.coerce.number().int().min(0).max(65_535).default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(7),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(20),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(MAX_TIMER_MS).default(900_000),
  // Not z.coerce.boolean(): that turns every non-empty string, including "false", into true.
  SEED_DEMO_DATA: z.enum(['true', 'false']).default('false'),
});

/** Validated settings, in the shape the rest of the code uses. */
export interface AppConfig {
  databaseUrl: string;
  port: number;
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: string;
  /** Days until a login expires (ADR 0008). */
  sessionTtlDays: number;
  /** Limits for register and login, per client IP. */
  authRateLimit: { max: number; windowMs: number };
  seedDemoData: boolean;
}

/**
 * Parses environment variables into an {@link AppConfig}.
 *
 * Takes the environment as a parameter so that tests can pass their own. The thrown message names
 * each bad variable but not its value, because DATABASE_URL contains a password.
 */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`Invalid configuration:\n${problems.join('\n')}`);
  }
  const values = result.data;
  return {
    databaseUrl: values.DATABASE_URL,
    port: values.PORT,
    nodeEnv: values.NODE_ENV,
    logLevel: values.LOG_LEVEL,
    sessionTtlDays: values.SESSION_TTL_DAYS,
    authRateLimit: { max: values.AUTH_RATE_LIMIT_MAX, windowMs: values.AUTH_RATE_LIMIT_WINDOW_MS },
    seedDemoData: values.SEED_DEMO_DATA === 'true',
  };
}
