/**
 * Tenant isolation middleware: every route under /teams/:teamId passes through it (ADR 0009).
 */
import { and, eq } from 'drizzle-orm';
import type { RequestHandler, Response } from 'express';
import { recordAuditEvent } from '../audit/log.js';
import type { Role } from '../authz/policy.js';
import type { Executor } from '../db/client.js';
import { memberships, teams } from '../db/schema.js';
import type { AppDeps } from '../deps.js';
import { problems } from './problem.js';
import { getAuth } from './require-auth.js';
import { uuidParam, versionParam } from './validate.js';

/** The team named in the URL, and the caller's place in it. */
export interface MembershipContext {
  team: { id: string; name: string; createdAt: Date; updatedAt: Date };
  role: Role;
}

/**
 * Loads a user's membership of a team, or undefined if either the team or the membership does not
 * exist. Services can call it again with a transaction when they need the role as it is right now,
 * for example after locking the team row.
 */
export async function findMembership(
  executor: Executor,
  teamId: string,
  userId: string,
): Promise<MembershipContext | undefined> {
  const [row] = await executor
    .select({
      team: {
        id: teams.id,
        name: teams.name,
        createdAt: teams.createdAt,
        updatedAt: teams.updatedAt,
      },
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(teams, eq(teams.id, memberships.teamId))
    .where(and(eq(memberships.teamId, teamId), eq(memberships.userId, userId)));
  return row;
}

/**
 * Creates middleware that lets only members of `:teamId` through. Handlers after it read the
 * result with {@link getMembership}.
 *
 * Use it on each route, after requireAuth, not with `router.use()`: only then can it see all of the
 * route's parameters. A malformed ID is a 400 for everyone, so it reveals nothing about the team.
 *
 * Membership is read from the database on every request, so removing someone takes effect at once.
 */
export function requireMembership(deps: Pick<AppDeps, 'db'>): RequestHandler {
  return async (req, res, next) => {
    const teamId = uuidParam(req, 'teamId');
    // Every path parameter in this API is a UUID, except the version number of a note. Checking
    // them all here keeps the documented order: malformed IDs (400) before membership (404).
    for (const name of Object.keys(req.params)) {
      if (name === 'version') versionParam(req);
      else uuidParam(req, name);
    }

    const userId = getAuth(res).user.id;
    const membership = await findMembership(deps.db, teamId, userId);
    // The same answer whether the team is missing or just not theirs, so outsiders cannot probe
    // which teams exist.
    if (!membership) {
      // Only attempts on a real team are recorded (ADR 0012). The event does not name the note in
      // the URL, if any: it is not looked up for outsiders, so nobody knows whether it exists.
      if ((await deps.db.$count(teams, eq(teams.id, teamId))) > 0) {
        await recordAuditEvent(deps.db, {
          teamId,
          actorId: userId,
          action: 'team.access',
          outcome: 'denied',
        });
      }
      throw problems.notFound('Team');
    }

    res.locals.membership = membership;
    next();
  };
}

/** Returns the caller's membership. Throws if the route forgot requireMembership. */
export function getMembership(res: Response): MembershipContext {
  const membership = res.locals.membership as MembershipContext | undefined;
  if (!membership)
    throw new Error('getMembership() needs requireMembership() earlier in the route');
  return membership;
}
