/**
 * Database queries of the notes module.
 *
 * Every query filters by team, even when it already has a note ID. A note ID from another team
 * therefore finds nothing, whatever the caller's rights are over there (ADR 0009).
 */
import { and, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import type { Visibility } from '../../authz/policy.js';
import type { Executor, Transaction } from '../../db/client.js';
import { notes, users } from '../../db/schema.js';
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
 * Matches notes with `text` anywhere in the title or body, ignoring case.
 *
 * In a LIKE pattern `%` and `_` are wildcards and `\` is the escape character, so each gets a
 * backslash in front. A search for "100%" then finds exactly that.
 */
function containsText(text: string): SQL | undefined {
  const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  return or(ilike(notes.title, pattern), ilike(notes.body, pattern));
}

/** Inserts a note and returns the stored row, including the values the database filled in. */
export async function insertNote(
  executor: Executor,
  values: Pick<typeof notes.$inferInsert, 'teamId' | 'authorId' | 'title' | 'body' | 'visibility'>,
): Promise<NoteRecord['note']> {
  const [row] = await executor.insert(notes).values(values).returning();
  if (!row) throw new Error('Inserting a note returned no row');
  return row;
}

/** Loads a note the user may see. Undefined covers both "no such note" and "hidden from you". */
export async function findVisibleNote(
  executor: Executor,
  key: { teamId: string; noteId: string; userId: string },
): Promise<NoteRecord | undefined> {
  const [row] = await executor
    .select(noteRecordColumns)
    .from(notes)
    .innerJoin(users, eq(users.id, notes.authorId))
    .where(and(eq(notes.teamId, key.teamId), eq(notes.id, key.noteId), visibleTo(key.userId)));
  return row;
}

/**
 * Whether the team has this note, even if the caller may not see it. Only for deciding whether a
 * refused request is worth an audit event (ADR 0012): the answer must never reach the response.
 */
export async function noteExists(
  executor: Executor,
  key: { teamId: string; noteId: string },
): Promise<boolean> {
  const count = await executor.$count(
    notes,
    and(eq(notes.teamId, key.teamId), eq(notes.id, key.noteId)),
  );
  return count > 0;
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

/** Updates a locked note. Drizzle skips undefined fields and sets `updated_at` (see schema.ts). */
export async function updateNoteRow(
  tx: Transaction,
  key: { teamId: string; noteId: string },
  changes: {
    title?: string | undefined;
    body?: string | undefined;
    visibility?: Visibility | undefined;
    version: number;
  },
): Promise<NoteRecord['note']> {
  const [row] = await tx
    .update(notes)
    .set(changes)
    .where(and(eq(notes.teamId, key.teamId), eq(notes.id, key.noteId)))
    .returning();
  if (!row) throw new Error('Updating a locked note returned no row');
  return row;
}

/** Deletes a locked note. */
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
