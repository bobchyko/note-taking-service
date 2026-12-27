/**
 * Routes of the audit module, mounted at /api/v1/teams/:teamId/audit-events in src/app.ts.
 *
 * There is only a read route. Events are written as part of the requests they describe, and nothing
 * can change or delete them (ADR 0012).
 */
import { Router } from 'express';
import type { AppDeps } from '../../deps.js';
import { requireAuth } from '../../http/require-auth.js';
import { getMembership, requireMembership } from '../../http/require-membership.js';
import { parseQuery } from '../../http/validate.js';
import { listAuditEventsQuerySchema } from './schemas.js';
import { listAuditEvents } from './service.js';

/** Creates the audit router. */
export function createAuditRouter(deps: AppDeps): Router {
  // mergeParams exposes :teamId, which belongs to the path this router is mounted at.
  const router = Router({ mergeParams: true });

  router.get('/', requireAuth(deps), requireMembership(deps), async (req, res) => {
    const query = parseQuery(req, listAuditEventsQuerySchema);
    const { team, role } = getMembership(res);
    res.json(await listAuditEvents(deps.db, { teamId: team.id, role }, query));
  });

  return router;
}
