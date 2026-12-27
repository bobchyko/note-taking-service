/**
 * Runs once before the integration suites: starts one throwaway Postgres container and migrates a
 * template database. Each test file then clones the template (see database.ts), which takes
 * milliseconds, instead of starting its own container or running the migrations again.
 */
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { migrateDatabase } from '../../src/db/migrate.js';

const TEMPLATE_DATABASE = 'notes_template';

declare module 'vitest' {
  // Types the values that tests read with `inject()`.
  export interface ProvidedContext {
    /** Connection string of the container's default database, used to create others. */
    adminDatabaseUrl: string;
    templateDatabase: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer('postgres:17-alpine')
    // Durability is pointless for throwaway data, and test files run in parallel with a pool each.
    .withCommand(['postgres', '-c', 'fsync=off', '-c', 'max_connections=300'])
    .start();

  const adminDatabaseUrl = container.getConnectionUri();
  const templateUrl = new URL(adminDatabaseUrl);
  templateUrl.pathname = `/${TEMPLATE_DATABASE}`;

  const admin = new pg.Client({ connectionString: adminDatabaseUrl });
  await admin.connect();
  await admin.query(`create database ${TEMPLATE_DATABASE}`);
  await admin.end();

  const templatePool = new pg.Pool({ connectionString: templateUrl.href });
  await migrateDatabase(templatePool);
  // Postgres can only clone a database that nobody is connected to.
  await templatePool.end();

  project.provide('adminDatabaseUrl', adminDatabaseUrl);
  project.provide('templateDatabase', TEMPLATE_DATABASE);

  return async () => {
    await container.stop();
  };
}
