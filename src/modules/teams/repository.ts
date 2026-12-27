/**
 * Database queries of the teams module. No rules here: service.ts decides what is allowed.
 *
 * Every function takes an Executor, so the service can run it inside a transaction.
 */
import { asc, eq } from 'drizzle-orm';
import type { Role } from '../../authz/policy.js';
import type { Executor, Transaction } from '../../db/client.js';
import { memberships, teams } from '../../db/schema.js';

export type TeamRow = typeof teams.$inferSelect;

/** Inserts a team. The caller must add its first admin in the same transaction. */
export async function insertTeam(tx: Transaction, name: string): Promise<TeamRow> {
  const [team] = await tx.insert(teams).values({ name }).returning();
  // An insert either returns its row or throws; this only satisfies the type checker.
  if (!team) throw new Error('Inserting a team returned no row');
  return team;
}

/** Lists the teams a user belongs to, with their role in each, sorted by name. */
export async function listTeamsOfUser(
  executor: Executor,
  userId: string,
): Promise<(TeamRow & { role: Role })[]> {
  return (
    executor
      .select({
        id: teams.id,
        name: teams.name,
        role: memberships.role,
        createdAt: teams.createdAt,
        updatedAt: teams.updatedAt,
      })
      // Starting from the user's memberships means other teams never enter the result.
      .from(memberships)
      .innerJoin(teams, eq(teams.id, memberships.teamId))
      .where(eq(memberships.userId, userId))
      // Names are not unique, so the ID breaks ties and keeps the order stable.
      .orderBy(asc(teams.name), asc(teams.id))
  );
}

/**
 * Locks the team row until the transaction ends, and returns whether the team exists.
 *
 * Every change to a team or its memberships takes this lock first, so such changes to one team run
 * one after another. See `lockTeamForMember` in service.ts for why that matters.
 */
export async function lockTeam(tx: Transaction, teamId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: teams.id })
    .from(teams)
    .where(eq(teams.id, teamId))
    .for('update');
  return rows.length > 0;
}

/** Renames a team. The schema's `$onUpdate` hook sets `updated_at`. */
export async function updateTeamName(
  tx: Transaction,
  teamId: string,
  name: string,
): Promise<TeamRow> {
  const [team] = await tx.update(teams).set({ name }).where(eq(teams.id, teamId)).returning();
  // The caller holds the row lock, so the team cannot have disappeared.
  if (!team) throw new Error('Updating a locked team returned no row');
  return team;
}

/** Deletes a team. The foreign keys delete its memberships and notes with it. */
export async function deleteTeamRow(tx: Transaction, teamId: string): Promise<void> {
  await tx.delete(teams).where(eq(teams.id, teamId));
}
