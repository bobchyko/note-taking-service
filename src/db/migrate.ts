/**
 * Applies pending migrations when the server starts, so `docker compose up` needs no extra step.
 */
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';

/** Resolves to <repo>/drizzle from both src/db/ (tsx, tests) and dist/db/ (production build). */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** Any fixed number works, as long as every instance of this service uses the same one. */
const MIGRATION_LOCK_ID = 7_283_401;

/**
 * Runs all pending migrations under a Postgres advisory lock.
 *
 * Two instances starting together would otherwise both see a migration as pending and both run it.
 * With the lock, the second one waits, then finds nothing left to do.
 */
export async function migrateDatabase(pool: pg.Pool): Promise<void> {
  // An advisory lock belongs to one connection, so lock, migration and unlock must share a client
  // instead of each taking whichever connection the pool offers.
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
    client.release();
  } catch (error) {
    // `true` closes the connection instead of returning it to the pool, which also releases the
    // lock if it was still held.
    client.release(true);
    throw error;
  }
}
