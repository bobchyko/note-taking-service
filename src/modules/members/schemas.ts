/**
 * Request and response schemas of the members module. They validate requests (routes.ts) and
 * describe the endpoints in the API documentation (openapi.ts).
 */
import { emailSchema, roleSchema, timestampSchema, uuidSchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';

/** Body of "add a member". They are named by email, since the caller cannot know their user ID. */
export const addMemberSchema = z
  .strictObject({ email: emailSchema, role: roleSchema.default('member') })
  // Swagger UI would otherwise fill in the first role of the list, which is `admin`.
  .openapi('AddMemberInput', { example: { email: 'carol@example.com', role: 'member' } });
export type AddMemberInput = z.output<typeof addMemberSchema>;

/** Body of "change a member's role". */
export const changeRoleSchema = z
  .strictObject({ role: roleSchema })
  .openapi('ChangeRoleInput', { example: { role: 'member' } });
export type ChangeRoleInput = z.output<typeof changeRoleSchema>;

/** A user as a member of one team. */
export const memberSchema = z
  .object({
    userId: uuidSchema,
    email: z.string().openapi({ example: 'bob@example.com' }),
    displayName: z.string().openapi({ example: 'Bob' }),
    role: roleSchema,
    joinedAt: timestampSchema,
  })
  .openapi('Member');

/** All members at once: teams are small, so this list has no paging. */
export const memberListSchema = z.object({ items: z.array(memberSchema) }).openapi('MemberList');
