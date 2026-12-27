/** Request and response schemas of the audit module, for validation and the OpenAPI document. */
import { AUDIT_ACTIONS, AUDIT_OUTCOMES, NOTE_FIELDS } from '../../audit/log.js';
import { timestampSchema, uuidSchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';

/** Query string of GET /audit-events. */
export const listAuditEventsQuerySchema = z.strictObject({
  // Query values arrive as strings, hence the coercion.
  limit: z.coerce.number().int().min(1).max(100).default(20).openapi({
    description: 'Largest number of events to return.',
  }),
  cursor: z.string().optional().openapi({ description: '`nextCursor` from the previous page.' }),
});
export type ListAuditEventsQuery = z.output<typeof listAuditEventsQuerySchema>;

/** An event as the API returns it. */
export const auditEventSchema = z
  .object({
    id: uuidSchema,
    actorId: uuidSchema.openapi({ description: 'The user who made the request.' }),
    action: z.enum(AUDIT_ACTIONS).openapi({
      description: '`team.access` is a request to any URL of the team by someone outside it.',
    }),
    outcome: z.enum(AUDIT_OUTCOMES),
    noteId: uuidSchema.nullable().openapi({
      description: 'Null for `note.list` and `team.access`. The note may be deleted by now.',
    }),
    noteIds: z
      .array(uuidSchema)
      .nullable()
      .openapi({
        description:
          'For `note.list`: the notes returned that were shared with the team. Private notes are ' +
          'left out without saying so. Null for other actions.',
      }),
    changedFields: z
      .array(z.enum(NOTE_FIELDS))
      .nullable()
      .openapi({
        description:
          'For `note.update`, `note.share` and `note.unshare`: the fields whose value changed, or ' +
          'would have if the request had been allowed. For `note.restore-version`: the fields ' +
          'whose value changed, or null if it was refused. Null for other actions.',
      }),
    createdAt: timestampSchema,
  })
  .openapi('AuditEvent');
export type AuditEventResponse = z.output<typeof auditEventSchema>;

/** One page of events. */
export const auditEventListSchema = z
  .object({
    items: z.array(auditEventSchema),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: 'Pass as `cursor` to get the next page; null on the last page.' }),
  })
  .openapi('AuditEventList');
export type AuditEventListResponse = z.output<typeof auditEventListSchema>;
