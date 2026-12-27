/**
 * Routes of the teams module, mounted at /api/v1/teams in src/app.ts.
 *
 * Handlers only translate between HTTP and the service. The middleware order on each route is the
 * documented order of errors: 401 (token), 400 (malformed ID), 404 (not a member), 400 (body), and
 * then whatever the service finds. Express 5 passes errors from async handlers to the error
 * handler, so there is no try/catch.
 */
import { Router } from 'express';
import type { AppDeps } from '../../deps.js';
import { getAuth, requireAuth } from '../../http/require-auth.js';
import { getMembership, requireMembership } from '../../http/require-membership.js';
import { jsonBody, parseBody } from '../../http/validate.js';
import { teamInputSchema } from './schemas.js';
import { createTeam, deleteTeam, getTeam, listTeams, updateTeam } from './service.js';

/** Creates the teams router. */
export function createTeamsRouter(deps: AppDeps): Router {
  const router = Router();
  const { db } = deps;

  // These two have no team in the URL, so any logged-in user may call them.
  router.post('/', requireAuth(deps), jsonBody, async (req, res) => {
    const input = parseBody(req, teamInputSchema);
    res.status(201).json(await createTeam(db, getAuth(res).user.id, input));
  });

  router.get('/', requireAuth(deps), async (_req, res) => {
    res.json({ items: await listTeams(db, getAuth(res).user.id) });
  });

  router.get('/:teamId', requireAuth(deps), requireMembership(deps), (_req, res) => {
    res.json(getTeam(getMembership(res)));
  });

  router.patch(
    '/:teamId',
    requireAuth(deps),
    requireMembership(deps),
    jsonBody,
    async (req, res) => {
      const input = parseBody(req, teamInputSchema);
      const { team } = getMembership(res);
      res.json(await updateTeam(db, team.id, getAuth(res).user.id, input));
    },
  );

  router.delete('/:teamId', requireAuth(deps), requireMembership(deps), async (_req, res) => {
    await deleteTeam(db, getMembership(res).team.id, getAuth(res).user.id);
    res.status(204).end();
  });

  return router;
}
