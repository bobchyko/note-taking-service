// Vitest runs two projects so that `npx vitest run test/unit` works without Docker, while the
// integration and smoke suites share one Postgres container started by test/helpers/global-setup.ts.
// See ADR 0011 for why integration tests use a real database.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // server.ts only wires real I/O together. The smoke test runs it in a child process, which
      // in-process coverage cannot see.
      exclude: ['src/server.ts'],
      thresholds: { lines: 90 },
    },
    projects: [
      { test: { name: 'unit', include: ['test/unit/**/*.test.ts'] } },
      {
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts', 'test/smoke/**/*.test.ts'],
          globalSetup: ['test/helpers/global-setup.ts'],
          testTimeout: 20_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
