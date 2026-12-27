/** Business rules of the audit module: who may read a team's audit log, and what it shows. */
import type { Role } from '../../authz/policy.js';
import type { Database } from '../../db/client.js';
import { assertTeamAction } from '../../http/authorize.js';
import { decodeCursor, encodeCursor } from '../../http/cursor.js';
import { listTeamVisibleEvents, type AuditEventRow } from './repository.js';
import type {
  AuditEventListResponse,
  AuditEventResponse,
  ListAuditEventsQuery,
} from './schemas.js';

/**
 * Converts a row to the response format. The recorded visibility is left out: every event that gets
 * this far is team-visible, so it would only hint that others exist.
 */
function toResponse(row: AuditEventRow): AuditEventResponse {
  return {
    id: row.id,
    actorId: row.actorId,
    action: row.action,
    outcome: row.outcome,
    noteId: row.noteId,
    noteIds: row.noteIds,
    changedFields: row.changedFields,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Returns one page of the team's audit log, newest first. Admins only. */
export async function listAuditEvents(
  db: Database,
  caller: { teamId: string; role: Role },
  query: ListAuditEventsQuery,
): Promise<AuditEventListResponse> {
  const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
  assertTeamAction(caller.role, 'audit:list');

  // One row more than asked for shows whether another page exists, without a second query.
  const rows = await listTeamVisibleEvents(db, {
    teamId: caller.teamId,
    after,
    limit: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(toResponse),
    nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
  };
}
