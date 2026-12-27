/** Opens the Postgres connection pool and wraps it with Drizzle. */
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

/** The Drizzle database handle the application uses. */
export type Database = NodePgDatabase<typeof schema>;

/** The handle passed to a `db.transaction(async (tx) => ...)` callback. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Either of the above. Repository functions take this, so the same query can run on its own or as
 * part of a caller's transaction.
 */
export type Executor = Database | Transaction;

/**
 * Creates a pool and its Drizzle wrapper. Connections open on first use, so this does no I/O.
 *
 * `onIdleError` is required because `pg` emits an `error` event when an idle connection drops, for
 * example when Postgres restarts. Without a listener, Node would treat it as fatal and exit; the
 * pool itself recovers by opening a new connection.
 */
export function createDatabase(
  databaseUrl: string,
  options: { onIdleError: (error: Error) => void; maxConnections?: number },
): { db: Database; pool: pg.Pool } {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: options.maxConnections ?? 10,
    // Fail a request instead of hanging it forever when the database is unreachable.
    connectionTimeoutMillis: 5000,
  });
  pool.on('error', options.onIdleError);
  return { db: drizzle(pool, { schema }), pool };
}
