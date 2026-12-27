/**
 * Writes the version history of notes (ADR 0013). Everything that inserts or updates a note calls
 * this: the notes repository, the demo data and the test helpers.
 */
import type { Executor } from './client.js';
import { noteVersions, type notes } from './schema.js';

/**
 * Stores the current state of the given notes as a version of each. `createdBy` is who made the
 * change; without it, each note's author is credited, which is right for new notes.
 *
 * Pass the transaction that wrote the notes, and the rows it returned. Then a note never has a
 * version that is missing from its history, and a rolled-back change leaves no trace in it.
 */
export async function insertNoteVersions(
  executor: Executor,
  rows: (typeof notes.$inferSelect)[],
  createdBy?: string,
): Promise<void> {
  await executor.insert(noteVersions).values(
    // Columns are named one by one, because the two tables share some names but not all meanings.
    rows.map((note) => ({
      noteId: note.id,
      version: note.version,
      title: note.title,
      body: note.body,
      visibility: note.visibility,
      createdBy: createdBy ?? note.authorId,
      createdAt: note.updatedAt,
    })),
  );
}
