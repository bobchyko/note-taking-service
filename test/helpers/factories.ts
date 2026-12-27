/**
 * Creates test data directly in the database. Each module's tests therefore depend only on that
 * module's endpoints: a bug in registration cannot break the notes tests.
 */
import { randomUUID } from 'node:crypto';
import type { Role } from '../../src/authz/policy.js';
import type { Database } from '../../src/db/client.js';
import { insertNoteVersions } from '../../src/db/note-versions.js';
import { memberships, notes, sessions, teams, users } from '../../src/db/schema.js';
import { hashPassword } from '../../src/security/password.js';
import { generateToken, hashToken } from '../../src/security/token.js';

/** The password of every user made by {@link createUser}. */
export const TEST_PASSWORD = 'correct-horse-battery';

/** Hashed once per test file, because hashing is slow on purpose. */
let testPasswordHash: Promise<string> | undefined;

/** Inserted rows are always returned; this only satisfies the type checker. */
function first<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('Expected the insert to return a row');
  return row;
}

export type TestUser = typeof users.$inferSelect & { token: string };
export type TestTeam = typeof teams.$inferSelect;
export type TestNote = typeof notes.$inferSelect;

/** Creates a login session and returns its token. Pass a past `expiresAt` for an expired one. */
export async function createSession(
  db: Database,
  userId: string,
  options: { expiresAt?: Date } = {},
): Promise<string> {
  const token = generateToken();
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    userId,
    expiresAt: options.expiresAt ?? new Date(Date.now() + 3_600_000),
  });
  return token;
}

/** Creates a user with a unique email who is already logged in; `token` is their bearer token. */
export async function createUser(
  db: Database,
  values: { email?: string; displayName?: string } = {},
): Promise<TestUser> {
  testPasswordHash ??= hashPassword(TEST_PASSWORD);
  const rows = await db
    .insert(users)
    .values({
      email: values.email ?? `user-${randomUUID()}@example.com`,
      displayName: values.displayName ?? 'Test User',
      passwordHash: await testPasswordHash,
    })
    .returning();
  const user = first(rows);
  return { ...user, token: await createSession(db, user.id) };
}

/** Adds a user to a team, as a plain member unless told otherwise. */
export async function addMember(
  db: Database,
  team: { id: string },
  user: { id: string },
  role: Role = 'member',
): Promise<void> {
  await db.insert(memberships).values({ teamId: team.id, userId: user.id, role });
}

/** Creates a team with the given admins and members. */
export async function createTeam(
  db: Database,
  values: { name?: string; admins?: { id: string }[]; members?: { id: string }[] } = {},
): Promise<TestTeam> {
  const rows = await db
    .insert(teams)
    .values({ name: values.name ?? 'Test Team' })
    .returning();
  const team = first(rows);
  for (const user of values.admins ?? []) await addMember(db, team, user, 'admin');
  for (const user of values.members ?? []) await addMember(db, team, user, 'member');
  return team;
}

/**
 * Creates a note, private unless told otherwise. Any column can be set, such as `createdAt` for
 * paging tests that need equal timestamps. Like the app, it stores the note's version as well; with
 * a `version` above 1, the earlier ones are missing, as for notes older than the version history.
 */
export async function createNote(
  db: Database,
  team: { id: string },
  author: { id: string },
  values: Partial<Omit<typeof notes.$inferInsert, 'teamId' | 'authorId'>> = {},
): Promise<TestNote> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(notes)
      .values({ title: 'Test note', ...values, teamId: team.id, authorId: author.id })
      .returning();
    await insertNoteVersions(tx, rows);
    return first(rows);
  });
}
