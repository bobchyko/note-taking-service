/**
 * Database queries of the auth module: users and their login sessions. Rules live in service.ts.
 *
 * Looking a session up by token is not here, because requireAuth does it for every module.
 */
import { and, eq, lte } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { sessions, users } from '../../db/schema.js';

/**
 * The columns the API may return. Queries name them explicitly, because selecting the whole row
 * would put the password hash one careless `res.json` away from a client.
 */
const publicUserColumns = {
  id: users.id,
  email: users.email,
  displayName: users.displayName,
  createdAt: users.createdAt,
};

/** A user without their password hash. */
export type PublicUser = Pick<
  typeof users.$inferSelect,
  'id' | 'email' | 'displayName' | 'createdAt'
>;

/** Adds a user. Throws a unique violation on `users_email_unique` if the email is in use. */
export async function insertUser(
  executor: Executor,
  values: { email: string; displayName: string; passwordHash: string },
): Promise<PublicUser> {
  const [user] = await executor.insert(users).values(values).returning(publicUserColumns);
  // An insert either returns its row or throws, so this only satisfies the type checker.
  if (!user) throw new Error('Inserting a user returned no row');
  return user;
}

/**
 * Finds a user for login. The hash is kept apart from the user, so that a caller has to ask for it
 * by name. `email` must already be lower-cased, as emailSchema does.
 */
export async function findUserForLogin(
  executor: Executor,
  email: string,
): Promise<{ user: PublicUser; passwordHash: string } | undefined> {
  const [row] = await executor
    // A nested object in `select` becomes a nested object in the result.
    .select({ user: publicUserColumns, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, email));
  return row;
}

/** Stores a login session. Takes the hash of the token, never the token itself. */
export async function insertSession(
  executor: Executor,
  values: { tokenHash: string; userId: string; expiresAt: Date },
): Promise<void> {
  await executor.insert(sessions).values(values);
}

/** Deletes one session, which makes its token useless from the next request on. */
export async function deleteSession(executor: Executor, tokenHash: string): Promise<void> {
  await executor.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

/** Deletes a user's sessions that had expired by `now`. */
export async function deleteExpiredSessions(
  executor: Executor,
  userId: string,
  now: Date,
): Promise<void> {
  await executor
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), lte(sessions.expiresAt, now)));
}
