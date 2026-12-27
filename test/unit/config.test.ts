/** Protects startup validation: a bad setting must stop the process with a useful message. */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const DATABASE_URL = 'postgres://user:hunter2@localhost:5432/notes';

describe('loadConfig', () => {
  it('needs only DATABASE_URL, and defaults to safe values', () => {
    expect(loadConfig({ DATABASE_URL })).toEqual({
      databaseUrl: DATABASE_URL,
      port: 3000,
      nodeEnv: 'development',
      logLevel: 'info',
      sessionTtlDays: 7,
      authRateLimit: { max: 20, windowMs: 900_000 },
      seedDemoData: false,
    });
  });

  it('converts numbers and booleans from strings', () => {
    const config = loadConfig({ DATABASE_URL, PORT: '8080', SEED_DEMO_DATA: 'true' });
    expect(config).toMatchObject({ port: 8080, seedDemoData: true });
  });

  it('reads the string "false" as false, so demo data stays off', () => {
    expect(loadConfig({ DATABASE_URL, SEED_DEMO_DATA: 'false' }).seedDemoData).toBe(false);
  });

  it('names every invalid variable', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/DATABASE_URL[^]*PORT/);
  });

  it('does not repeat the database password in the error', () => {
    const load = () => loadConfig({ DATABASE_URL: 'mysql://user:hunter2@localhost/notes' });
    expect(load).toThrow(/DATABASE_URL/);
    expect(load).not.toThrow(/hunter2/);
  });
});
