/**
 * Business rules for the version history of a note: listing, reading and restoring (ADR 0013).
 *
 * The rule to protect: sharing a note must not expose what it said while it was private. A version
 * the caller may not see is treated like one that does not exist, in the response and in what team
 * admins can read in the audit log. The rule itself is `canViewNoteVersion` in src/authz/policy.ts.
 */
import {
  recordAuditEvent,
  transactionRecordingDenials,
  type AuditAction,
} from '../../audit/log.js';
import {
  canViewNote,
  canViewNoteVersion,
  versionVisibility,
  type NoteActor,
} from '../../authz/policy.js';
import type { Database } from '../../db/client.js';
import { decodeVersionCursor, encodeVersionCursor } from '../../http/cursor.js';
import { assertIfMatch } from '../../http/etag.js';
import { problems } from '../../http/problem.js';
import {
  findNote,
  findNoteVersion,
  listVisibleNoteVersions,
  updateNoteRow,
  type NoteRecord,
  type NoteVersionSummaryRecord,
} from './repository.js';
import type {
  ListNoteVersionsQuery,
  NoteResponse,
  NoteVersionListResponse,
  NoteVersionResponse,
  NoteVersionSummaryResponse,
} from './schemas.js';
import { auditBase, lockNoteFor, toResponse, type TeamCaller } from './service.js';

/** Converts a row to the response format. Fields are listed so new columns stay private. */
function toSummary({ version, createdBy }: NoteVersionSummaryRecord): NoteVersionSummaryResponse {
  return {
    version: version.version,
    title: version.title,
    visibility: version.visibility,
    createdBy: { id: createdBy.id, displayName: createdBy.displayName },
    createdAt: version.createdAt.toISOString(),
  };
}

const actorOf = (caller: TeamCaller): NoteActor => ({ userId: caller.user.id, role: caller.role });

/** Loads the note for a read, or throws 404. A hidden note is recorded as a refusal of `action`. */
async function findVisibleNote(
  db: Database,
  caller: TeamCaller,
  noteId: string,
  action: AuditAction,
): Promise<NoteRecord['note']> {
  const record = await findNote(db, { teamId: caller.teamId, noteId });
  if (!record) throw problems.notFound('Note');
  if (!canViewNote(actorOf(caller), record.note)) {
    await recordAuditEvent(db, {
      ...auditBase(caller),
      action,
      outcome: 'denied',
      note: record.note,
    });
    throw problems.notFound('Note');
  }
  return record.note;
}

/** Returns one page of the versions the caller may see, newest first and without their text. */
export async function listNoteVersions(
  db: Database,
  caller: TeamCaller,
  noteId: string,
  query: ListNoteVersionsQuery,
): Promise<NoteVersionListResponse> {
  const before = query.cursor === undefined ? undefined : decodeVersionCursor(query.cursor);
  const action = 'note.list-versions';
  const note = await findVisibleNote(db, caller, noteId, action);

  // One row more than asked for shows whether another page exists, without a second query. Hidden
  // versions are filtered out in the query, so they cannot be what is on that next page.
  const rows = await listVisibleNoteVersions(db, {
    teamId: caller.teamId,
    noteId,
    userId: caller.user.id,
    before,
    limit: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);

  // Recorded before anything is returned. The event depends only on the note, never on which
  // versions were found, so an admin who reads it learns nothing about hidden ones.
  await recordAuditEvent(db, { ...auditBase(caller), action, outcome: 'allowed', note });
  return {
    items: page.map(toSummary),
    nextCursor:
      rows.length > query.limit && last ? encodeVersionCursor(last.version.version) : null,
  };
}

/** Returns one version with its text, or throws 404 if it does not exist or is hidden. */
export async function getNoteVersion(
  db: Database,
  caller: TeamCaller,
  noteId: string,
  version: number,
): Promise<NoteVersionResponse> {
  const action = 'note.view-version';
  const note = await findVisibleNote(db, caller, noteId, action);
  // A second query is safe here, because versions never change: at worst the note is un-shared in
  // between, and the caller gets a version they were allowed to read when they asked.
  const record = await findNoteVersion(db, { teamId: caller.teamId, noteId, version });
  if (!record) throw problems.notFound('Version');

  const allowed = canViewNoteVersion(actorOf(caller), note, record.version);
  await recordAuditEvent(db, {
    ...auditBase(caller),
    action,
    outcome: allowed ? 'allowed' : 'denied',
    // Not the note's own visibility. For a private version of a shared note this says 'private',
    // which keeps the event from admins: neither the author's reading of an old draft nor anyone's
    // refused attempt may tell them that the draft exists.
    note: { id: noteId, visibility: versionVisibility(note, record.version) },
  });
  // The same 404 as for a missing version; only the audit log knows the difference.
  if (!allowed) throw problems.notFound('Version');
  return { ...toSummary(record), body: record.version.body };
}

/**
 * Makes an old version the current one again, as a NEW version with its title and body. History is
 * never rewritten, so a restore can itself be undone.
 *
 * The note keeps its current visibility: only the author may share or un-share, and an admin may
 * restore. An author can restore a private draft into a shared note, which publishes that text. It
 * is the same as pasting it in, and they are the one person who may do that (ADR 0013).
 */
export async function restoreNoteVersion(
  db: Database,
  caller: TeamCaller,
  noteId: string,
  version: number,
  ifMatch: string | undefined,
): Promise<NoteResponse> {
  const action = 'note.restore-version';
  return transactionRecordingDenials(db, async (tx, deny) => {
    // Permission on the note comes before the version is looked up. Whoever may not edit gets the
    // same 403 for a visible, a hidden and a missing version, and so cannot tell them apart.
    const { note, author } = await lockNoteFor(
      tx,
      caller,
      noteId,
      ['note:edit'],
      () => ({ action }),
      deny,
    );

    const record = await findNoteVersion(tx, { teamId: caller.teamId, noteId, version });
    if (!record) throw problems.notFound('Version');
    // An admin may edit a shared note, but not dig up what it said before it was shared.
    if (!canViewNoteVersion(actorOf(caller), note, record.version)) {
      deny({
        ...auditBase(caller),
        action,
        note: { id: noteId, visibility: versionVisibility(note, record.version) },
      });
      throw problems.notFound('Version');
    }
    // Last, as for edits: a 428 or 412 for a hidden version would reveal that it exists.
    assertIfMatch(ifMatch, note.version);

    const { title, body } = record.version;
    const restored = await updateNoteRow(
      tx,
      { teamId: caller.teamId, noteId },
      { title, body, version: note.version + 1 },
      caller.user.id,
    );
    await recordAuditEvent(tx, {
      ...auditBase(caller),
      action,
      outcome: 'allowed',
      // The note's visibility, because this changes the note as an edit does. The event does not
      // say which version was restored, since that could be one that admins may not know about.
      note,
      changedFields: (['title', 'body'] as const).filter(
        (field) => note[field] !== restored[field],
      ),
    });
    return toResponse({ note: restored, author });
  });
}
