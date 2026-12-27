/**
 * Pagination cursors for lists sorted newest first: by (created_at, id), or by version number for
 * the versions of one note.
 *
 * A cursor marks the last item of a page, and the next page starts strictly after it. Unlike page
 * numbers, this neither skips nor repeats items when notes are added or deleted between requests.
 */
import { z } from 'zod';
import { problems } from './problem.js';

/** The sort key of the last item on a page. `id` breaks ties between equal timestamps. */
export interface Cursor {
  createdAt: Date;
  id: string;
}

const payloadSchema = z.tuple([
  // Exactly the format written by toISOString(). The year check rejects dates such as year 0000,
  // which are valid here but which Postgres refuses.
  z.iso.datetime({ precision: 3 }).refine((value) => value >= '1970'),
  z.uuid(),
]);

/** Encodes a position as an opaque, URL-safe string. */
export function encodeCursor(cursor: Cursor): string {
  const payload = [cursor.createdAt.toISOString(), cursor.id];
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

/**
 * Decodes a cursor from a request, throwing 400 INVALID_CURSOR if it is malformed.
 *
 * Cursors are not signed. A forged one can only choose where a page starts; the query still applies
 * the team and visibility filters, so it reveals nothing.
 */
export function decodeCursor(value: string): Cursor {
  try {
    const json: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    const [createdAt, id] = payloadSchema.parse(json);
    return { createdAt: new Date(createdAt), id };
  } catch {
    throw problems.invalidCursor();
  }
}

/** Encodes the version number of the last item on a page of a note's versions. */
export function encodeVersionCursor(version: number): string {
  return Buffer.from(JSON.stringify([version])).toString('base64url');
}

/**
 * Decodes a cursor made by {@link encodeVersionCursor}, throwing 400 INVALID_CURSOR for anything
 * else, a cursor of another list included. As above, a forged one reveals nothing.
 */
export function decodeVersionCursor(value: string): number {
  try {
    const json: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    // The bounds of a Postgres integer, which would answer anything larger with an error.
    const [version] = z.tuple([z.int().min(1).max(2_147_483_647)]).parse(json);
    return version;
  } catch {
    throw problems.invalidCursor();
  }
}
