/**
 * Database queries of the members module. No rules here: service.ts decides what is allowed.
 *
 * Every query on memberships filters by team_id, so a user ID from another team finds nothing.
 */
import { and, asc, eq } from 'drizzle-orm';
import type { Role } from '../../authz/policy.js';
import type { Executor, Transaction } from '../../db/client.js';
import { memberships, users } from '../../db/schema.js';

/** The columns the API shows for a member. The password hash is never selected. */
const memberColumns = {
  userId: users.id,
  email: users.email,
  displayName: users.displayName,
  role: memberships.role,
  joinedAt: memberships.createdAt,
};

export interface Member {
  userId: string;
  email: string;
  displayName: string;
  role: Role;
  joinedAt: Date;
}

/** Selects one membership: both halves of the primary key. */
const isMembership = (teamId: string, userId: string) =>
  and(eq(memberships.teamId, teamId), eq(memberships.userId, userId));

/** Lists a team's members, longest-standing first. */
export async function listMembersOfTeam(executor: Executor, teamId: string): Promise<Member[]> {
  return (
    executor
      .select(memberColumns)
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.teamId, teamId))
      // The ID breaks ties between people added in the same millisecond.
      .orderBy(asc(memberships.createdAt), asc(memberships.userId))
  );
}

/** Finds one member of a team, or undefined if that user is not in it. */
export async function findMember(
  executor: Executor,
  teamId: string,
  userId: string,
): Promise<Member | undefined> {
  const [member] = await executor
    .select(memberColumns)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(isMembership(teamId, userId));
  return member;
}

/** Finds a registered user by email. `email` must be lower-cased, as emailSchema does. */
export async function findUserByEmail(
  executor: Executor,
  email: string,
): Promise<{ id: string; email: string; displayName: string } | undefined> {
  const [user] = await executor
    .select({ id: users.id, email: users.email, displayName: users.displayName })
    .from(users)
    .where(eq(users.email, email));
  return user;
}

/**
 * Adds a user to a team. Returns when they joined, or undefined if they were already a member.
 *
 * `onConflictDoNothing` leaves the duplicate check to the primary key: an existing row is kept
 * unchanged and nothing is returned. Unlike an error, that does not abort the transaction.
 */
export async function insertMembership(
  tx: Transaction,
  values: { teamId: string; userId: string; role: Role },
): Promise<{ joinedAt: Date } | undefined> {
  const [row] = await tx
    .insert(memberships)
    .values(values)
    .onConflictDoNothing()
    .returning({ joinedAt: memberships.createdAt });
  return row;
}

/** Counts a team's admins. Only reliable while the team row is locked. */
export async function countAdmins(tx: Transaction, teamId: string): Promise<number> {
  return tx.$count(memberships, and(eq(memberships.teamId, teamId), eq(memberships.role, 'admin')));
}

/** Changes a member's role. */
export async function updateMemberRole(
  tx: Transaction,
  teamId: string,
  userId: string,
  role: Role,
): Promise<void> {
  await tx.update(memberships).set({ role }).where(isMembership(teamId, userId));
}

/** Removes a member. Their notes stay, because notes reference the user, not the membership. */
export async function deleteMembership(
  tx: Transaction,
  teamId: string,
  userId: string,
): Promise<void> {
  await tx.delete(memberships).where(isMembership(teamId, userId));
}
