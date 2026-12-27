/** Database queries of the audit module. It only reads; src/audit/log.ts does the writing. */
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { auditEvents } from '../../db/schema.js';
import type { Cursor } from '../../http/cursor.js';

export type AuditEventRow = typeof auditEvents.$inferSelect;

/**
 * Lists a team's events, newest first, without those that would reveal a private note (ADR 0012).
 *
 * The filter uses the visibility recorded with the event, not the note's current one. A note that
 * was shared for a while shows exactly the events from that time, and deleted notes work as well.
 * Filtering here, not afterwards, keeps hidden events from showing up as short pages or cursors.
 */
export async function listTeamVisibleEvents(
  executor: Executor,
  filter: { teamId: string; limit: number; after?: Cursor | undefined },
): Promise<AuditEventRow[]> {
  const { after } = filter;
  return (
    executor
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.teamId, filter.teamId),
          // Events without a note are lists, which leave private notes out, and outsiders' attempts.
          or(isNull(auditEvents.noteId), eq(auditEvents.noteVisibility, 'team')),
          // Compares the pair as one value, as the notes list does.
          after &&
            sql`(${auditEvents.createdAt}, ${auditEvents.id}) < (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      // Must match the cursor comparison above and audit_events_team_created_idx.
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(filter.limit)
  );
}
