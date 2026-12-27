/**
 * Routes of the members module, mounted at /api/v1/teams/:teamId/members in src/app.ts.
 *
 * As in the teams routes, the middleware order on each route is the documented order of errors:
 * token, malformed IDs, membership, and only then the body.
 */
import { Router, type Response } from 'express';
import type { AppDeps } from '../../deps.js';
import { getAuth, requireAuth } from '../../http/require-auth.js';
import { getMembership, requireMembership } from '../../http/require-membership.js';
import { jsonBody, parseBody, uuidParam } from '../../http/validate.js';
import { addMemberSchema, changeRoleSchema } from './schemas.js';
import { addMember, changeRole, listMembers, removeMember, type MemberActor } from './service.js';

/** Collects what the middleware established: who is calling, and for which team. */
function getActor(res: Response): MemberActor {
  return { teamId: getMembership(res).team.id, userId: getAuth(res).user.id };
}

/** Creates the members router. */
export function createMembersRouter(deps: AppDeps): Router {
  // mergeParams exposes :teamId, which belongs to the path this router is mounted at.
  const router = Router({ mergeParams: true });
  const { db } = deps;

  router.get('/', requireAuth(deps), requireMembership(deps), async (_req, res) => {
    res.json({ items: await listMembers(db, getMembership(res)) });
  });

  router.post('/', requireAuth(deps), requireMembership(deps), jsonBody, async (req, res) => {
    const input = parseBody(req, addMemberSchema);
    res.status(201).json(await addMember(db, getActor(res), input));
  });

  router.patch(
    '/:userId',
    requireAuth(deps),
    requireMembership(deps),
    jsonBody,
    async (req, res) => {
      const userId = uuidParam(req, 'userId');
      const input = parseBody(req, changeRoleSchema);
      res.json(await changeRole(db, getActor(res), userId, input));
    },
  );

  router.delete('/:userId', requireAuth(deps), requireMembership(deps), async (req, res) => {
    await removeMember(db, getActor(res), uuidParam(req, 'userId'));
    res.status(204).end();
  });

  return router;
}
