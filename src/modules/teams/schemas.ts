/**
 * Request and response schemas of the teams module. They validate requests (routes.ts) and describe
 * the endpoints in the API documentation (openapi.ts).
 */
import { roleSchema, timestampSchema, uuidSchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';

/** Body of both "create" and "rename". The name is all a team has that a client can set. */
export const teamInputSchema = z
  // Strict: an unknown field is an error, so a typo is reported instead of silently ignored.
  .strictObject({
    // Trimmed before the length check, so a name of only spaces is rejected as empty.
    name: z.string().trim().min(1).max(100).openapi({ example: 'My new team' }),
  })
  .openapi('TeamInput');
export type TeamInput = z.output<typeof teamInputSchema>;

/** A team as its members see it. */
export const teamSchema = z
  .object({
    id: uuidSchema,
    name: z.string().openapi({ example: 'Team Red' }),
    role: roleSchema,
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .openapi('Team', { description: "`role` is the caller's own role in the team." });

/** Wrapped in an object, not a bare array, so that fields such as a cursor can be added later. */
export const teamListSchema = z.object({ items: z.array(teamSchema) }).openapi('TeamList');
