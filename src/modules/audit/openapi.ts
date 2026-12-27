/** OpenAPI description of the audit endpoint. Called from src/openapi-document.ts. */
import {
  API_PREFIX,
  bearerSecurity,
  jsonResponse,
  problemResponses,
  type RegisterPaths,
} from '../../http/openapi.js';
import { idParamSchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';
import { auditEventListSchema, listAuditEventsQuerySchema } from './schemas.js';

/** Registers the audit path. */
export const registerAuditPaths: RegisterPaths = (registry) => {
  registry.registerPath({
    tags: ['Audit'],
    security: bearerSecurity,
    method: 'get',
    path: `${API_PREFIX}/teams/{teamId}/audit-events`,
    summary: "List a team's audit log",
    description:
      'Admins only. Shows who viewed, created, changed, shared, un-shared or deleted notes, who ' +
      'used their version history, and who was refused, newest first. What happened to a note ' +
      'while it was private is never included, nor is anyone reading, or trying to read or ' +
      'restore, a version from that time.',
    request: { params: z.object({ teamId: idParamSchema }), query: listAuditEventsQuerySchema },
    responses: {
      200: jsonResponse('One page of events', auditEventListSchema),
      ...problemResponses(400, 401, 403, 404),
    },
  });
};
