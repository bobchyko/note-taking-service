/** Zod building blocks shared by several modules, for both validation and the OpenAPI document. */
import { ROLES, VISIBILITIES } from '../authz/policy.js';
import { z } from './zod.js';

export const uuidSchema = z.uuid().openapi({ example: '3f0c2b8e-6a52-4c0e-9d5b-2f6f3f1f7a10' });

/**
 * An ID in the path of a request. It has no example, because Swagger UI fills examples into the
 * form and sends them: a made-up ID looks real and only leads to a puzzling 404. Without one, the
 * box stays empty and Swagger UI asks for it.
 */
export const idParamSchema = z.uuid();

/**
 * A note's version number in a URL. Only plain digits: z.coerce would also accept "1e0" or "0x1".
 * The upper bound is that of a Postgres integer, which would otherwise answer with an error.
 */
export const versionParamSchema = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .transform(Number)
  .refine((version) => version <= 2_147_483_647)
  // The generator would describe a string; clients should see the number that it stands for. No
  // example, as for IDs: restoring whichever version was filled in could publish an old draft.
  .openapi({ type: 'integer', minimum: 1, pattern: undefined });

/** Timestamps in responses: ISO 8601 in UTC, which is how `res.json` writes a Date. */
export const timestampSchema = z.iso.datetime().openapi({ example: '2026-01-15T09:30:00.000Z' });

/**
 * An email address, lower-cased so that it matches the stored form. Use it wherever an email comes
 * in: a lookup with the original capitals would find nothing.
 */
export const emailSchema = z
  .email()
  .max(254)
  .toLowerCase()
  .openapi({ example: 'alice@example.com' });

export const roleSchema = z.enum(ROLES).openapi('Role');

export const visibilitySchema = z.enum(VISIBILITIES).openapi('Visibility', {
  description:
    '`private`: only the author can see the note. `team`: every team member can read it.',
});
