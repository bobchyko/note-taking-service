/**
 * Business rules of the notes module: permissions, transactions and conflict detection.
 *
 * The rules themselves are in src/authz/policy.ts. This file loads the facts they need, in an order
 * that never tells a user about a note they cannot see (ADR 0009). It also records every access and
 * every refusal in the audit log (ADR 0012). Reading and restoring earlier versions is in
 * version-service.ts.
 */
import {
  NOTE_FIELDS,
  recordAuditEvent,
  transactionRecordingDenials,
  type AuditEvent,
  type Deny,
} from '../../audit/log.js';
import { canViewNote, type NoteAction, type NoteActor, type Role } from '../../authz/policy.js';
import type { Database, Transaction } from '../../db/client.js';
import { isForeignKeyViolation } from '../../db/errors.js';
import { assertNoteAction, assertTeamAction } from '../../http/authorize.js';
import { decodeCursor, encodeCursor } from '../../http/cursor.js';
import { assertIfMatch } from '../../http/etag.js';
import { problems } from '../../http/problem.js';
import { findMembership } from '../../http/require-membership.js';
import {
  deleteNoteRow,
  findNote,
  insertNote,
  listVisibleNotes,
  lockNote,
  updateNoteRow,
  type NoteRecord,
} from './repository.js';
import type {
  CreateNoteInput,
  ListNotesQuery,
  NoteListResponse,
  NoteResponse,
  UpdateNoteInput,
} from './schemas.js';

/** The caller, already confirmed as a member of the team by requireMembership. */
export interface TeamCaller {
  teamId: string;
  role: Role;
  user: { id: string; displayName: string };
}

/** The part of an audit event that is the same for everything a caller does in one request. */
export function auditBase(caller: TeamCaller): Pick<AuditEvent, 'teamId' | 'actorId'> {
  return { teamId: caller.teamId, actorId: caller.user.id };
}

/** Converts database rows to the response format. Fields are listed so new columns stay private. */
export function toResponse({ note, author }: NoteRecord): NoteResponse {
  return {
    id: note.id,
    teamId: note.teamId,
    author: { id: author.id, displayName: author.displayName },
    title: note.title,
    body: note.body,
    visibility: note.visibility,
    version: note.version,
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
  };
}

/** Creates a note written by the caller. */
export async function createNote(
  db: Database,
  caller: TeamCaller,
  input: CreateNoteInput,
): Promise<NoteResponse> {
  assertTeamAction(caller.role, 'note:create');
  try {
    // One transaction, so there is never a note without its audit event, or the reverse.
    return await db.transaction(async (tx) => {
      const note = await insertNote(tx, {
        ...input,
        teamId: caller.teamId,
        authorId: caller.user.id,
      });
      await recordAuditEvent(tx, {
        ...auditBase(caller),
        action: 'note.create',
        outcome: 'allowed',
        note,
      });
      return toResponse({ note, author: caller.user });
    });
  } catch (error) {
    // The team was deleted after the membership check. Answer as if it had been gone all along.
    if (isForeignKeyViolation(error, 'notes_team_id_teams_id_fk')) throw problems.notFound('Team');
    throw error;
  }
}

/** Returns one page of the notes the caller may see, newest first. */
export async function listNotes(
  db: Database,
  caller: TeamCaller,
  query: ListNotesQuery,
): Promise<NoteListResponse> {
  const { cursor, limit, ...filters } = query;
  const after = cursor === undefined ? undefined : decodeCursor(cursor);
  assertTeamAction(caller.role, 'note:list');

  // One row more than asked for shows whether another page exists, without a second query.
  const rows = await listVisibleNotes(db, {
    ...filters,
    teamId: caller.teamId,
    userId: caller.user.id,
    after,
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);

  // The page contains whole notes, so listing is reading. Recorded before anything is returned: if
  // this fails, the caller gets an error and no notes. Team admins can read the event, so the
  // caller's own private notes are left out of it.
  await recordAuditEvent(db, {
    ...auditBase(caller),
    action: 'note.list',
    outcome: 'allowed',
    noteIds: page.filter(({ note }) => note.visibility === 'team').map(({ note }) => note.id),
  });
  return {
    items: page.map(toResponse),
    nextCursor: rows.length > limit && last ? encodeCursor(last.note) : null,
  };
}

/** Returns one note, or throws 404 if it does not exist or is hidden from the caller. */
export async function getNote(
  db: Database,
  caller: TeamCaller,
  noteId: string,
): Promise<NoteResponse> {
  // One query answers both questions, "does it exist?" and "may they see it?". With two, the note
  // could be deleted or shared in between, and a refusal would go unrecorded or be recorded wrongly.
  const record = await findNote(db, { teamId: caller.teamId, noteId });
  if (!record) throw problems.notFound('Note');

  if (!canViewNote({ userId: caller.user.id, role: caller.role }, record.note)) {
    // The caller gets the same 404 as above; only the audit log knows the difference.
    await recordAuditEvent(db, {
      ...auditBase(caller),
      action: 'note.view',
      outcome: 'denied',
      note: record.note,
    });
    throw problems.notFound('Note');
  }
  // Before the note is returned, so nobody reads it without a trace.
  await recordAuditEvent(db, {
    ...auditBase(caller),
    action: 'note.view',
    outcome: 'allowed',
    note: record.note,
  });
  return toResponse(record);
}

/**
 * Locks a note and checks that the caller may do all of `actions` to it. Every write starts here.
 *
 * With the row locked, the note's author and visibility cannot change before the write. Otherwise
 * an author could make a note private just after an admin passed the check, and the admin would
 * still edit it. The caller's membership is not locked: if they are demoted after the check below,
 * this one change still finishes (ADR 0009).
 *
 * A refusal is passed to `deny`, because an event written here would be rolled back with the rest
 * of the transaction. `describe` says what the caller was trying to do, for that event.
 */
export async function lockNoteFor(
  tx: Transaction,
  caller: TeamCaller,
  noteId: string,
  actions: NoteAction[],
  describe: (note: NoteRecord['note']) => Pick<AuditEvent, 'action' | 'changedFields'>,
  deny: Deny,
): Promise<NoteRecord> {
  const record = await lockNote(tx, { teamId: caller.teamId, noteId });
  if (!record) throw problems.notFound('Note');

  // Waiting for the lock can take a while, so read the role again: the caller may have been demoted
  // or removed since requireMembership ran. This takes no lock, so it cannot cause a deadlock.
  const membership = await findMembership(tx, caller.teamId, caller.user.id);
  if (!membership) {
    // The same event as requireMembership records for anyone else outside the team.
    deny({ ...auditBase(caller), action: 'team.access' });
    throw problems.notFound('Team');
  }

  const actor: NoteActor = { userId: caller.user.id, role: membership.role };
  try {
    for (const action of actions) assertNoteAction(actor, record.note, action);
  } catch (error) {
    deny({ ...auditBase(caller), ...describe(record.note), note: record.note });
    throw error;
  }
  return record;
}

/**
 * Describes an edit for the audit log: sharing and un-sharing have names of their own, because they
 * change who can read the note. Fields sent with the value they already had are not listed.
 */
function describeEdit(note: NoteRecord['note'], changes: UpdateNoteInput) {
  const changedFields = NOTE_FIELDS.filter(
    (field) => changes[field] !== undefined && changes[field] !== note[field],
  );
  if (!changedFields.includes('visibility')) {
    return { action: 'note.update', changedFields } as const;
  }
  const action = changes.visibility === 'team' ? 'note.share' : 'note.unshare';
  return { action, changedFields } as const;
}

/**
 * Applies an edit if the caller may make it and has seen the latest version (ADR 0010).
 *
 * Of two simultaneous edits based on the same version, the second waits for the lock, then finds
 * that the version has moved on and gets a 412.
 */
export async function updateNote(
  db: Database,
  caller: TeamCaller,
  noteId: string,
  changes: UpdateNoteInput,
  ifMatch: string | undefined,
): Promise<NoteResponse> {
  // Sending `visibility` at all needs the author's right, even if the value would not change. A
  // rule that depended on the current value would be harder to explain and to rely on.
  const actions: NoteAction[] =
    changes.visibility === undefined ? ['note:edit'] : ['note:edit', 'note:change-visibility'];

  return transactionRecordingDenials(db, async (tx, deny) => {
    const { note, author } = await lockNoteFor(
      tx,
      caller,
      noteId,
      actions,
      (current) => describeEdit(current, changes),
      deny,
    );
    // After the 404 and 403 checks: a 428 for a hidden note would reveal that it exists.
    assertIfMatch(ifMatch, note.version);

    const updated = await updateNoteRow(
      tx,
      { teamId: caller.teamId, noteId },
      // Safe to compute here, because the lock keeps `note.version` current.
      { ...changes, version: note.version + 1 },
      caller.user.id,
    );
    const wasOrIsShared = note.visibility === 'team' || updated.visibility === 'team';
    await recordAuditEvent(tx, {
      ...auditBase(caller),
      ...describeEdit(note, changes),
      outcome: 'allowed',
      // Sharing and un-sharing both count as team-visible: the team can see the note on one side of
      // the change, and its admins should be able to see when that began and ended.
      note: { id: noteId, visibility: wasOrIsShared ? 'team' : 'private' },
    });
    return toResponse({ note: updated, author });
  });
}

/** Deletes a note and its history for good. No If-Match needed: deleting does not depend on what the note says. */
export async function deleteNote(db: Database, caller: TeamCaller, noteId: string): Promise<void> {
  await transactionRecordingDenials(db, async (tx, deny) => {
    const action = 'note.delete';
    const { note } = await lockNoteFor(
      tx,
      caller,
      noteId,
      ['note:delete'],
      () => ({ action }),
      deny,
    );
    await deleteNoteRow(tx, { teamId: caller.teamId, noteId });
    await recordAuditEvent(tx, { ...auditBase(caller), action, outcome: 'allowed', note });
  });
}
