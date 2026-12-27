/**
 * Database queries of the notes module.
 *
 * Every query filters by team, even when it already has a note ID. A note ID from another team
 * therefore finds nothing, whatever the caller's rights are over there (ADR 0009).
 */
import { and, desc, eq, ilike, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Visibility } from '../../authz/policy.js';
import type { Executor, Transaction } from '../../db/client.js';
import { insertNoteVersions } from '../../db/note-versions.js';
import { notes, noteVersions, users } from '../../db/schema.js';
import type { Cursor } from '../../http/cursor.js';

/** A note row together with the public details of its author. */
export interface NoteRecord {
  note: typeof notes.$inferSelect;
  author: { id: string; displayName: string };
}

/** The columns of a {@link NoteRecord}. Names the author's columns so no email or hash leaks. */
const noteRecordColumns = {
  note: notes,
  author: { id: users.id, displayName: users.displayName },
};

/**
 * The SQL form of `canViewNote` in src/authz/policy.ts: my own notes, plus those shared with the
 * team. Keep the two in step. Filtering in the query, not afterwards, means hidden notes can never
 * affect page sizes, cursors or search results.
 */
function visibleTo(userId: string): SQL | undefined {
  return or(eq(notes.authorId, userId), eq(notes.visibility, 'team'));
}

/**
 * The SQL form of `canViewNoteVersion` in src/authz/policy.ts, for queries that join a version with
 * its note: all versions of my own notes, and otherwise only versions that were shared, of notes
 * that still are. Keep the two in step.
 *
 * Checking only the note would show everyone what it said before it was shared (ADR 0013).
 */
function versionVisibleTo(userId: string): SQL | undefined {
  return or(
    eq(notes.authorId, userId),
    and(eq(notes.visibility, 'team'), eq(noteVersions.visibility, 'team')),
  );
}

/**
 * Matches notes with `text` anywhere in the title or body, ignoring case.
 *
 * In a LIKE pattern `%` and `_` are wildcards and `\` is the escape character, so each gets a
 * backslash in front. A search for "100%" then finds exactly that.
 */
function containsText(text: string): SQL | undefined {
  const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  return or(ilike(notes.title, pattern), ilike(notes.body, pattern));
}

/**
 * Inserts a note with its first version, and returns the stored row, including the values the
 * database filled in. Takes a Transaction so that neither can be stored without the other.
 */
export async function insertNote(
  tx: Transaction,
  values: Pick<typeof notes.$inferInsert, 'teamId' | 'authorId' | 'title' | 'body' | 'visibility'>,
): Promise<NoteRecord['note']> {
  const [row] = await tx.insert(notes).values(values).returning();
  if (!row) throw new Error('Inserting a note returned no row');
  await insertNoteVersions(tx, [row]);
  return row;
}

/**
 * Loads a note of the team without checking whether the user may see it. The caller must ask
 * `canViewNote` before returning anything, and must answer "hidden" and "missing" the same way.
 */
export async function findNote(
  executor: Executor,
  key: { teamId: string; noteId: string },
): Promise<NoteRecord | undefined> {
  const [row] = await executor
    .select(noteRecordColumns)
    .from(notes)
    .innerJoin(users, eq(users.id, notes.authorId))
    .where(and(eq(notes.teamId, key.teamId), eq(notes.id, key.noteId)));
  return row;
}

/**
 * Loads a note and locks it until the transaction ends. If another transaction holds the lock, this
 * waits and then returns the note as that transaction left it.
 *
 * It does NOT check visibility: the caller must pass the result to `assertNoteAction`. It takes a
 * Transaction because outside one the lock would be released immediately.
 */
export async function lockNote(
  tx: Transaction,
  key: { teamId: string; noteId: string },
): Promise<NoteRecord | undefined> {
  const [row] = await tx
    .select(noteRecordColumns)
    .from(notes)
    .innerJoin(users, eq(users.id, notes.authorId))
    .where(and(eq(notes.teamId, key.teamId), eq(notes.id, key.noteId)))
    // `of` limits the lock to the note. Locking the author's row too would make unrelated requests
    // of that user wait.
    .for('update', { of: notes });
  return row;
}

/**
 * Updates a locked note and adds the result to its version history. `editorId` is who made the
 * change. Drizzle skips undefined fields and sets `updated_at` (see schema.ts).
 */
export async function updateNoteRow(
  tx: Transaction,
  key: { teamId: string; noteId: string },
  changes: {
    title?: string | undefined;
    body?: string | undefined;
    visibility?: Visibility | undefined;
    version: number;
  },
  editorId: string,
): Promise<NoteRecord['note']> {
  const [row] = await tx
    .update(notes)
    .set(changes)
    .where(and(eq(notes.teamId, key.teamId), eq(notes.id, key.noteId)))
    .returning();
  if (!row) throw new Error('Updating a locked note returned no row');
  await insertNoteVersions(tx, [row], editorId);
  return row;
}

/** Deletes a locked note. The database deletes its versions with it. */
export async function deleteNoteRow(
  tx: Transaction,
  key: { teamId: string; noteId: string },
): Promise<void> {
  await tx.delete(notes).where(and(eq(notes.teamId, key.teamId), eq(notes.id, key.noteId)));
}

/** What to list. `after` is the last note of the previous page. */
export interface ListNotesFilter {
  teamId: string;
  userId: string;
  limit: number;
  after?: Cursor | undefined;
  q?: string | undefined;
  visibility?: Visibility | undefined;
  authorId?: string | undefined;
}

/** Lists the notes the user may see, newest first. */
export async function listVisibleNotes(
  executor: Executor,
  filter: ListNotesFilter,
): Promise<NoteRecord[]> {
  const { after, q, authorId } = filter;

  return (
    executor
      .select(noteRecordColumns)
      .from(notes)
      .innerJoin(users, eq(users.id, notes.authorId))
      .where(
        // `and` ignores undefined conditions, which is how unused filters drop out.
        and(
          eq(notes.teamId, filter.teamId),
          visibleTo(filter.userId),
          filter.visibility && eq(notes.visibility, filter.visibility),
          authorId ? eq(notes.authorId, authorId) : undefined,
          q === undefined ? undefined : containsText(q),
          // Compares the pair as one value: an older note, or an equal timestamp and a smaller ID.
          // Postgres can serve this form straight from the (team_id, created_at, id) index.
          after &&
            sql`(${notes.createdAt}, ${notes.id}) < (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      // Must match the cursor comparison above. The ID makes the order total, so notes created in
      // the same millisecond are neither skipped nor repeated.
      .orderBy(desc(notes.createdAt), desc(notes.id))
      .limit(filter.limit)
  );
}

/** A stored version together with the public details of whoever made it. */
export interface NoteVersionRecord {
  version: typeof noteVersions.$inferSelect;
  createdBy: { id: string; displayName: string };
}

/** The columns of a {@link NoteVersionRecord}. */
const versionRecordColumns = {
  version: noteVersions,
  createdBy: { id: users.id, displayName: users.displayName },
};

/**
 * Loads one version of a note, or undefined if there is none with that number.
 *
 * It does NOT check visibility: the caller must ask `canViewNoteVersion`, and must answer "hidden"
 * and "missing" the same way. Versions never change, so reading one needs no lock.
 */
export async function findNoteVersion(
  executor: Executor,
  key: { teamId: string; noteId: string; version: number },
): Promise<NoteVersionRecord | undefined> {
  const [row] = await executor
    .select(versionRecordColumns)
    .from(noteVersions)
    // Only for the team filter: like every query here, this must find nothing in another team.
    .innerJoin(notes, eq(notes.id, noteVersions.noteId))
    .innerJoin(users, eq(users.id, noteVersions.createdBy))
    .where(
      and(
        eq(notes.teamId, key.teamId),
        eq(noteVersions.noteId, key.noteId),
        eq(noteVersions.version, key.version),
      ),
    );
  return row;
}

/** A version without its body, which the list leaves out: 100 of them could be megabytes. */
export type NoteVersionSummaryRecord = Omit<NoteVersionRecord, 'version'> & {
  version: Omit<NoteVersionRecord['version'], 'body'>;
};

/**
 * Lists the versions of a note that the user may see, newest first. `before` is the last version
 * number of the previous page.
 *
 * The filter also reads the note's visibility, so this stays safe if the note is un-shared after
 * the caller checked it. Filtering here, not afterwards, keeps hidden versions from showing up as
 * short pages or in cursors.
 */
export async function listVisibleNoteVersions(
  executor: Executor,
  filter: {
    teamId: string;
    noteId: string;
    userId: string;
    limit: number;
    before?: number | undefined;
  },
): Promise<NoteVersionSummaryRecord[]> {
  return (
    executor
      .select({
        version: {
          noteId: noteVersions.noteId,
          version: noteVersions.version,
          title: noteVersions.title,
          visibility: noteVersions.visibility,
          createdBy: noteVersions.createdBy,
          createdAt: noteVersions.createdAt,
        },
        createdBy: versionRecordColumns.createdBy,
      })
      .from(noteVersions)
      .innerJoin(notes, eq(notes.id, noteVersions.noteId))
      .innerJoin(users, eq(users.id, noteVersions.createdBy))
      .where(
        and(
          eq(notes.teamId, filter.teamId),
          eq(noteVersions.noteId, filter.noteId),
          versionVisibleTo(filter.userId),
          filter.before === undefined ? undefined : lt(noteVersions.version, filter.before),
        ),
      )
      // By number, not by time: an edit that waited for a lock has the time it started, which can
      // be before that of the edit it waited for.
      .orderBy(desc(noteVersions.version))
      .limit(filter.limit)
  );
}
