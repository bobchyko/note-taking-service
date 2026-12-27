/**
 * Business rules of the teams module: who may change a team, and in which transaction.
 *
 * Routes call these functions after checking the token, membership and input. The permission rules
 * themselves are in src/authz/policy.ts (ADR 0009).
 */
import type { Role } from '../../authz/policy.js';
import type { Database, Transaction } from '../../db/client.js';
import { assertTeamAction } from '../../http/authorize.js';
import { problems } from '../../http/problem.js';
import { findMembership, type MembershipContext } from '../../http/require-membership.js';
import { insertMembership } from '../members/repository.js';
import {
  deleteTeamRow,
  insertTeam,
  listTeamsOfUser,
  lockTeam,
  updateTeamName,
  type TeamRow,
} from './repository.js';
import type { TeamInput } from './schemas.js';

/** A team together with the caller's role in it, which is how the API always shows teams. */
export type TeamView = TeamRow & { role: Role };

/**
 * Locks a team for a change by one of its members, and returns their membership as it is now.
 * Throws 404 if the team was deleted or the caller was removed in the meantime.
 *
 * Every write to a team or its members starts with this. requireMembership has already read the
 * role, but another request may have changed it since. With the lock held, neither the caller's
 * role nor the set of admins can change until this transaction ends. That makes the permission
 * check and the "at least one admin" check reliable.
 *
 * The order matters. Under Postgres's default isolation level each statement sees what was
 * committed before it started, so the membership must be read after the lock has been granted.
 * Taking the team lock before any other also means these transactions cannot deadlock each other.
 */
export async function lockTeamForMember(
  tx: Transaction,
  teamId: string,
  userId: string,
): Promise<MembershipContext> {
  const exists = await lockTeam(tx, teamId);
  const membership = exists ? await findMembership(tx, teamId, userId) : undefined;
  if (!membership) throw problems.notFound('Team');
  return membership;
}

/** Creates a team with the caller as its admin. */
export async function createTeam(
  db: Database,
  userId: string,
  input: TeamInput,
): Promise<TeamView> {
  // One transaction, so a failure cannot leave behind a team that nobody can manage or even see.
  return db.transaction(async (tx) => {
    const team = await insertTeam(tx, input.name);
    await insertMembership(tx, { teamId: team.id, userId, role: 'admin' });
    return { ...team, role: 'admin' };
  });
}

/** Lists the caller's own teams. Needs no permission check: the query only finds memberships. */
export async function listTeams(db: Database, userId: string): Promise<TeamView[]> {
  return listTeamsOfUser(db, userId);
}

/** Shows the team that requireMembership has already loaded. */
export function getTeam({ team, role }: MembershipContext): TeamView {
  assertTeamAction(role, 'team:view');
  return { ...team, role };
}

/** Renames a team. Admins only. */
export async function updateTeam(
  db: Database,
  teamId: string,
  userId: string,
  input: TeamInput,
): Promise<TeamView> {
  return db.transaction(async (tx) => {
    const { role } = await lockTeamForMember(tx, teamId, userId);
    assertTeamAction(role, 'team:update');
    return { ...(await updateTeamName(tx, teamId, input.name)), role };
  });
}

/**
 * Permanently deletes a team with its memberships and all its notes. Admins only.
 *
 * This includes other people's private notes, which the admin could never read. That cost is
 * accepted and recorded in ADR 0009.
 */
export async function deleteTeam(db: Database, teamId: string, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const { role } = await lockTeamForMember(tx, teamId, userId);
    assertTeamAction(role, 'team:delete');
    await deleteTeamRow(tx, teamId);
  });
}
