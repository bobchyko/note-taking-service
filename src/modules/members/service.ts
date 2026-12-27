/**
 * Business rules of the members module: who may add, promote and remove people, and the rule that a
 * team always keeps at least one admin (ADR 0009).
 *
 * Every write begins with `lockTeamForMember`, which makes changes to one team run one at a time
 * and re-reads the caller's role. Its comment in ../teams/service.ts explains why.
 */
import { canRemoveMember } from '../../authz/policy.js';
import type { Database, Transaction } from '../../db/client.js';
import { assertTeamAction } from '../../http/authorize.js';
import { problems } from '../../http/problem.js';
import type { MembershipContext } from '../../http/require-membership.js';
import { lockTeamForMember } from '../teams/service.js';
import {
  countAdmins,
  deleteMembership,
  findMember,
  findUserByEmail,
  insertMembership,
  listMembersOfTeam,
  updateMemberRole,
  type Member,
} from './repository.js';
import type { AddMemberInput, ChangeRoleInput } from './schemas.js';

/** Who is asking, about which team. */
export interface MemberActor {
  teamId: string;
  userId: string;
}

/** Lists the members of the caller's team. Any member may see it. */
export async function listMembers(
  db: Database,
  { team, role }: MembershipContext,
): Promise<Member[]> {
  assertTeamAction(role, 'member:list');
  return listMembersOfTeam(db, team.id);
}

/**
 * Adds a registered user to the team by email. Admins only.
 *
 * Permission is checked before the email is looked up. The "no such user" answer reveals whether an
 * email is registered; ADR 0009 accepts that for admins, and this order keeps it from plain members.
 */
export async function addMember(
  db: Database,
  actor: MemberActor,
  input: AddMemberInput,
): Promise<Member> {
  return db.transaction(async (tx) => {
    const { role } = await lockTeamForMember(tx, actor.teamId, actor.userId);
    assertTeamAction(role, 'member:add');

    const user = await findUserByEmail(tx, input.email);
    if (!user) throw problems.userNotFound();

    const added = await insertMembership(tx, {
      teamId: actor.teamId,
      userId: user.id,
      role: input.role,
    });
    if (!added) throw problems.alreadyMember();

    return {
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      role: input.role,
      joinedAt: added.joinedAt,
    };
  });
}

/** Loads the member a request is about, or throws 404. */
async function getTarget(tx: Transaction, teamId: string, userId: string): Promise<Member> {
  const target = await findMember(tx, teamId, userId);
  if (!target) throw problems.notFound('Member');
  return target;
}

/**
 * Throws 409 if `target` is the team's only admin, because nobody could manage the team without
 * them. Call it before removing or demoting someone, with the team locked: otherwise two admins
 * leaving at the same moment would each see the other and both succeed.
 */
async function assertNotLastAdmin(tx: Transaction, teamId: string, target: Member): Promise<void> {
  if (target.role === 'admin' && (await countAdmins(tx, teamId)) === 1) {
    throw problems.lastAdmin();
  }
}

/** Changes a member's role. Admins only, and they may demote themselves. */
export async function changeRole(
  db: Database,
  actor: MemberActor,
  targetUserId: string,
  input: ChangeRoleInput,
): Promise<Member> {
  return db.transaction(async (tx) => {
    const { role } = await lockTeamForMember(tx, actor.teamId, actor.userId);
    // 404 before 403 is the order used across the API. It reveals nothing here, because every
    // member can already list the others.
    const target = await getTarget(tx, actor.teamId, targetUserId);
    assertTeamAction(role, 'member:change-role');

    // Only a demotion can cost the team its last admin; setting admin on an admin changes nothing.
    if (input.role !== 'admin') await assertNotLastAdmin(tx, actor.teamId, target);
    await updateMemberRole(tx, actor.teamId, targetUserId, input.role);
    return { ...target, role: input.role };
  });
}

/**
 * Removes a member: admins may remove anyone, and everyone may leave.
 *
 * It takes effect on the person's next request, because requireMembership reads the table every
 * time. Their notes are kept, and they regain access to their private ones if they rejoin.
 */
export async function removeMember(
  db: Database,
  actor: MemberActor,
  targetUserId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const { role } = await lockTeamForMember(tx, actor.teamId, actor.userId);
    const target = await getTarget(tx, actor.teamId, targetUserId);
    if (!canRemoveMember(role, target.userId === actor.userId)) {
      throw problems.forbidden('Only team admins can remove other members.');
    }
    await assertNotLastAdmin(tx, actor.teamId, target);
    await deleteMembership(tx, actor.teamId, targetUserId);
  });
}
