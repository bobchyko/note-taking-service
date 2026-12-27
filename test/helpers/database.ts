/** Gives each test file a private database, so files can run in parallel without interfering. */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';

export interface TestDatabase {
  url: string;
  /** Deletes the database, closing any connection still open to it. */
  drop: () => Promise<void>;
}

/** Runs one statement on the container's default database. */
async function runAsAdmin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: inject('adminDatabaseUrl') });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/**
 * Creates a database. It is a migrated clone of the template by default; pass `{ empty: true }`
 * for one without tables, to test migrations or a first start.
 */
export async function createTestDatabase(options: { empty?: boolean } = {}): Promise<TestDatabase> {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const template = options.empty ? 'template0' : inject('templateDatabase');
  await runAsAdmin(`create database ${name} template ${template}`);

  const url = new URL(inject('adminDatabaseUrl'));
  url.pathname = `/${name}`;
  return { url: url.href, drop: () => runAsAdmin(`drop database if exists ${name} with (force)`) };
}
