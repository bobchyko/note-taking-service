/**
 * Request and response schemas of the notes module.
 *
 * routes.ts validates requests with them and openapi.ts documents them, so the two cannot disagree.
 * Requests use `strictObject`: a misspelled field gets a 400 instead of being silently ignored.
 */
import { timestampSchema, uuidSchema, visibilitySchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';

/** Trimmed before the length check, so a title of only spaces counts as empty. */
const titleSchema = z.string().trim().min(1).max(200).openapi({ example: 'Sprint retro' });

/** Not trimmed: leading and trailing whitespace can be meaningful in the text of a note. */
const bodySchema = z.string().max(50_000).openapi({ example: 'What went well: ...' });

/** Body of POST /notes. A note is private unless the author asks to share it (ADR 0005). */
export const createNoteSchema = z
  .strictObject({
    title: titleSchema,
    body: bodySchema.default(''),
    visibility: visibilitySchema.default('private'),
  })
  .openapi('CreateNote');
export type CreateNoteInput = z.output<typeof createNoteSchema>;

/** Body of PATCH /notes/:noteId. Fields left out keep their value. */
export const updateNoteSchema = z
  .strictObject({
    title: titleSchema.optional(),
    body: bodySchema.optional(),
    visibility: visibilitySchema.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, 'Send at least one field to change')
  // The OpenAPI generator cannot see inside `refine`, so the rule is stated again for it.
  // The example has one field only. Swagger UI sends it as it stands, and one with every field would
  // replace the text and stop sharing the note for someone who only meant to change the title.
  .openapi('UpdateNote', { minProperties: 1, example: { title: 'Sprint retro, updated' } });
export type UpdateNoteInput = z.output<typeof updateNoteSchema>;

/** Query string of GET /notes. All filters are optional and combine with AND. */
export const listNotesQuerySchema = z.strictObject({
  // Query values arrive as strings, hence the coercion.
  limit: z.coerce.number().int().min(1).max(100).default(20).openapi({
    description: 'Largest number of notes to return.',
  }),
  cursor: z.string().optional().openapi({
    description: '`nextCursor` from the previous page. Keep the other parameters the same.',
  }),
  q: z.string().min(1).max(200).optional().openapi({
    description:
      'Text to find in the title or body, ignoring case. `%` and `_` have no special meaning.',
  }),
  visibility: visibilitySchema.optional(),
  // No example: Swagger UI fills examples into the form, and a made-up author matches no notes, so
  // anyone trying this endpoint would get a puzzling empty list.
  authorId: uuidSchema.optional().openapi({ example: undefined }),
});
export type ListNotesQuery = z.output<typeof listNotesQuerySchema>;

/** A note as the API returns it. */
export const noteSchema = z
  .object({
    id: uuidSchema,
    teamId: uuidSchema,
    author: z.object({ id: uuidSchema, displayName: z.string().openapi({ example: 'Alice' }) }),
    title: z.string().openapi({ example: 'Sprint retro' }),
    body: z.string().openapi({ example: 'What went well: ...' }),
    visibility: visibilitySchema,
    version: z.int().openapi({
      example: 1,
      description: 'Goes up by one on every update. The ETag is this number in quotes.',
    }),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .openapi('Note');
export type NoteResponse = z.output<typeof noteSchema>;

/** One page of notes. */
export const noteListSchema = z
  .object({
    items: z.array(noteSchema),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: 'Pass as `cursor` to get the next page; null on the last page.' }),
  })
  .openapi('NoteList');
export type NoteListResponse = z.output<typeof noteListSchema>;

/** Query string of GET /notes/:noteId/versions. */
export const listNoteVersionsQuerySchema = z.strictObject({
  // Query values arrive as strings, hence the coercion.
  limit: z.coerce.number().int().min(1).max(100).default(20).openapi({
    description: 'Largest number of versions to return.',
  }),
  cursor: z.string().optional().openapi({ description: '`nextCursor` from the previous page.' }),
});
export type ListNoteVersionsQuery = z.output<typeof listNoteVersionsQuerySchema>;

/** One entry in the list of versions: everything but the body. */
export const noteVersionSummarySchema = z
  .object({
    version: z.int().openapi({ example: 1 }),
    title: z.string().openapi({ example: 'Sprint retro' }),
    visibility: visibilitySchema.openapi({
      description: 'Who could see the note at this version.',
    }),
    createdBy: z
      .object({ id: uuidSchema, displayName: z.string().openapi({ example: 'Alice' }) })
      .openapi({ description: 'Who made this version.' }),
    createdAt: timestampSchema,
  })
  .openapi('NoteVersionSummary');
export type NoteVersionSummaryResponse = z.output<typeof noteVersionSummarySchema>;

/** One version with its full text. */
export const noteVersionSchema = noteVersionSummarySchema
  .extend({ body: z.string().openapi({ example: 'What went well: ...' }) })
  .openapi('NoteVersion');
export type NoteVersionResponse = z.output<typeof noteVersionSchema>;

/** One page of versions. */
export const noteVersionListSchema = z
  .object({
    items: z.array(noteVersionSummarySchema),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: 'Pass as `cursor` to get the next page; null on the last page.' }),
  })
  .openapi('NoteVersionList');
export type NoteVersionListResponse = z.output<typeof noteVersionListSchema>;
