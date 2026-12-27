/**
 * Recognises Postgres errors by code.
 *
 * Some rules are safest to leave to the database: checking "is this email free?" before inserting
 * would let two simultaneous requests both pass. Services insert first, then use these helpers to
 * turn the constraint violation into the right HTTP error.
 */
import pg from 'pg';

/**
 * Finds the Postgres error behind `error`, or undefined if there is none. Drizzle wraps driver
 * errors in its own class and puts the original on `cause`, so the chain has to be followed.
 */
export function getPgError(error: unknown): pg.DatabaseError | undefined {
  let current = error;
  while (current instanceof Error) {
    if (current instanceof pg.DatabaseError) return current;
    current = current.cause;
  }
  return undefined;
}

function hasCode(error: unknown, code: string, constraint?: string): boolean {
  const pgError = getPgError(error);
  return pgError?.code === code && (constraint === undefined || pgError.constraint === constraint);
}

/** True for a duplicate key (23505), optionally only on the named constraint. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  return hasCode(error, '23505', constraint);
}

/** True for a reference to a missing row (23503), such as a team deleted mid-request. */
export function isForeignKeyViolation(error: unknown, constraint?: string): boolean {
  return hasCode(error, '23503', constraint);
}

/**
 * True when text contains a NUL character (22021). It is legal in JSON and in a URL, but Postgres
 * cannot store it. The error handler turns this into a 400 for every endpoint at once.
 */
export function isInvalidTextError(error: unknown): boolean {
  return hasCode(error, '22021');
}
