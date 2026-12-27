/**
 * Writes the audit log: who viewed, created, changed, shared, un-shared or deleted a note, who used
 * its version history, and who was refused (ADR 0012). Reading it back is the job of src/modules/audit.
 *
 * Every function here throws if the event cannot be stored, and callers let that error through. The
 * request then fails, because an access that leaves no trace is worse than one that did not happen.
 */
import type { Visibility } from '../authz/policy.js';
import type { Database, Executor, Transaction } from '../db/client.js';
import { auditEvents } from '../db/schema.js';

/** Everything that can be recorded. `team.access` is a non-member using any URL of the team. */
export const AUDIT_ACTIONS = [
  'note.view',
  'note.list',
  'note.create',
  'note.update',
  'note.share',
  'note.unshare',
  'note.delete',
  'note.list-versions',
  'note.view-version',
  'note.restore-version',
  'team.access',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_OUTCOMES = ['allowed', 'denied'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

/** The fields of a note that an edit can change. */
export const NOTE_FIELDS = ['title', 'body', 'visibility'] as const;
export type NoteField = (typeof NOTE_FIELDS)[number];

/**
 * One event to record. There is deliberately no place for the content of a note, nor for a version
 * number: "the author restored version 2" would tell admins that a hidden version 2 exists.
 */
export interface AuditEvent {
  teamId: string;
  actorId: string;
  action: AuditAction;
  outcome: AuditOutcome;
  /**
   * The note, with its visibility at the time, which decides whether team admins see the event. For
   * an event about one version, pass `versionVisibility` from src/authz/policy.ts instead.
   */
  note?: { id: string; visibility: Visibility };
  /** For lists: the returned notes. Leave private ones out, because admins can read this. */
  noteIds?: string[];
  changedFields?: NoteField[];
}

/**
 * Stores one event.
 *
 * For a change, pass the transaction that makes it, so both are saved or neither is. For a read,
 * call this before returning the data.
 */
export async function recordAuditEvent(executor: Executor, event: AuditEvent): Promise<void> {
  // Columns are listed one by one because callers pass whole note rows as `note`.
  await executor.insert(auditEvents).values({
    teamId: event.teamId,
    actorId: event.actorId,
    action: event.action,
    outcome: event.outcome,
    noteId: event.note?.id,
    noteVisibility: event.note?.visibility,
    noteIds: event.noteIds,
    changedFields: event.changedFields,
  });
}

/** Reports a refusal inside a transaction. Throw the HTTP error right after calling it. */
export type Deny = (event: Omit<AuditEvent, 'outcome'>) => void;

/**
 * Runs a transaction in which permission can be refused, and records the refusal.
 *
 * Throwing the 403 or 404 rolls the transaction back, and would take an event written inside it
 * along. So `deny` only remembers the event, and it is stored after the rollback. By then the
 * transaction has returned its connection, so this cannot wait for a second one while holding one.
 */
export async function transactionRecordingDenials<T>(
  db: Database,
  work: (tx: Transaction, deny: Deny) => Promise<T>,
): Promise<T> {
  const denied: AuditEvent[] = [];
  try {
    return await db.transaction((tx) =>
      work(tx, (event) => denied.push({ ...event, outcome: 'denied' })),
    );
  } catch (error) {
    for (const event of denied) await recordAuditEvent(db, event);
    throw error;
  }
}
