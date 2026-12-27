/**
 * Business rules of the notes module: permissions, transactions and conflict detection.
 *
 * The rules themselves are in src/authz/policy.ts. This file loads the facts they need, in an order
 * that never tells a user about a note they cannot see (ADR 0009).
 */
import type { NoteAction, NoteActor, Role } from '../../authz/policy.js';
import type { Database, Transaction } from '../../db/client.js';
import { isForeignKeyViolation } from '../../db/errors.js';
import { assertNoteAction, assertTeamAction } from '../../http/authorize.js';
import { decodeCursor, encodeCursor } from '../../http/cursor.js';
import { assertIfMatch } from '../../http/etag.js';
import { problems } from '../../http/problem.js';
import { findMembership } from '../../http/require-membership.js';
import {
  deleteNoteRow,
  findVisibleNote,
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

/** Converts database rows to the response format. Fields are listed so new columns stay private. */
function toResponse({ note, author }: NoteRecord): NoteResponse {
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
    const note = await insertNote(db, {
      ...input,
      teamId: caller.teamId,
      authorId: caller.user.id,
    });
    return toResponse({ note, author: caller.user });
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
  const record = await findVisibleNote(db, {
    teamId: caller.teamId,
    noteId,
    userId: caller.user.id,
  });
  if (!record) throw problems.notFound('Note');
  return toResponse(record);
}

/**
 * Locks a note and checks that the caller may do all of `actions` to it. Every write starts here.
 *
 * With the row locked, the facts behind the decision cannot change before the write. Otherwise an
 * author could make a note private just after an admin passed the check, and the admin would still
 * edit it.
 */
async function lockNoteFor(
  tx: Transaction,
  caller: TeamCaller,
  noteId: string,
  actions: NoteAction[],
): Promise<NoteRecord> {
  const record = await lockNote(tx, { teamId: caller.teamId, noteId });
  if (!record) throw problems.notFound('Note');

  // Waiting for the lock can take a while, so read the role again: the caller may have been demoted
  // or removed since requireMembership ran. This takes no lock, so it cannot cause a deadlock.
  const membership = await findMembership(tx, caller.teamId, caller.user.id);
  if (!membership) throw problems.notFound('Team');

  const actor: NoteActor = { userId: caller.user.id, role: membership.role };
  for (const action of actions) assertNoteAction(actor, record.note, action);
  return record;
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

  return db.transaction(async (tx) => {
    const { note, author } = await lockNoteFor(tx, caller, noteId, actions);
    // After the 404 and 403 checks: a 428 for a hidden note would reveal that it exists.
    assertIfMatch(ifMatch, note.version);

    const updated = await updateNoteRow(
      tx,
      { teamId: caller.teamId, noteId },
      // Safe to compute here, because the lock keeps `note.version` current.
      { ...changes, version: note.version + 1 },
    );
    return toResponse({ note: updated, author });
  });
}

/** Deletes a note for good. No If-Match needed: deleting does not depend on what the note says. */
export async function deleteNote(db: Database, caller: TeamCaller, noteId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockNoteFor(tx, caller, noteId, ['note:delete']);
    await deleteNoteRow(tx, { teamId: caller.teamId, noteId });
  });
}
