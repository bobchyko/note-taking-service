/**
 * Request and response schemas of the auth module. The same schemas validate requests and generate
 * the OpenAPI document, so the two cannot disagree.
 *
 * `strictObject` rejects unknown fields, so a misspelt field gives an error instead of being
 * silently ignored.
 */
import { emailSchema, timestampSchema, uuidSchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';

/** Bounds the work one request can cause; also the longest password anyone can have. */
const PASSWORD_MAX_LENGTH = 128;

export const registerBodySchema = z
  .strictObject({
    // Not one of the demo accounts, so that "Try it out" in Swagger UI succeeds.
    email: emailSchema.openapi({ example: 'erin@example.com' }),
    // Trimmed before the length check, so a name of only spaces is rejected.
    displayName: z.string().trim().min(1).max(100).openapi({ example: 'Erin' }),
    // Length is the only rule. Forced symbols and digits mostly produce predictable passwords.
    password: z
      .string()
      .min(12)
      .max(PASSWORD_MAX_LENGTH)
      .openapi({ example: 'a-long-passphrase', format: 'password' }),
  })
  .openapi('RegisterRequest');

export const loginBodySchema = z
  .strictObject({
    email: emailSchema,
    // No minimum of 12 here: a short password is simply a wrong one, and gets the usual 401.
    password: z
      .string()
      .min(1)
      .max(PASSWORD_MAX_LENGTH)
      .openapi({ example: 'demo-password-123', format: 'password' }),
  })
  .openapi('LoginRequest');

/** A user as they see themselves. Other people get the narrower shapes of members and notes. */
export const userSchema = z
  .object({
    id: uuidSchema,
    email: emailSchema,
    displayName: z.string().openapi({ example: 'Alice' }),
    createdAt: timestampSchema,
  })
  .openapi('User');

export const loginResponseSchema = z
  .object({
    token: z.string().openapi({
      description: 'Send it as `Authorization: Bearer <token>`. It is shown only this once.',
    }),
    expiresAt: timestampSchema,
    user: userSchema,
  })
  .openapi('LoginResponse');

export type RegisterBody = z.output<typeof registerBodySchema>;
export type LoginBody = z.output<typeof loginBodySchema>;
