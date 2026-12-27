/**
 * Shared pieces for describing endpoints in the OpenAPI document.
 *
 * Each module's openapi.ts registers its own routes with these helpers, reusing the Zod schemas
 * that validate requests, so the documentation cannot drift from the validation. The document is
 * assembled in src/openapi-document.ts.
 */
import type { OpenAPIRegistry, ResponseConfig } from '@asteasolutions/zod-to-openapi';
import { PROBLEM_CODES } from './problem.js';
import { z } from './zod.js';

/** Name of the bearer token scheme, registered in src/openapi-document.ts. */
export const BEARER_SCHEME = 'bearerAuth';

/** `security` value for routes that need a login. Leave it out on public routes. */
export const bearerSecurity = [{ [BEARER_SCHEME]: [] as string[] }];

/** Full path prefix of the API, for use in registered paths. */
export const API_PREFIX = '/api/v1';

/** The error body, matching ProblemBody in problem.ts. */
export const problemSchema = z
  .object({
    type: z.string().openapi({ example: 'about:blank' }),
    title: z.string().openapi({ example: 'Not Found' }),
    status: z.int().openapi({ example: 404 }),
    detail: z.string().openapi({ example: 'Note not found.' }),
    code: z.enum(PROBLEM_CODES).openapi({ example: 'NOT_FOUND' }),
    errors: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .openapi({ description: 'The invalid fields, for VALIDATION_ERROR.' }),
  })
  .openapi('Problem');

/** What each error status means across the API. */
const PROBLEM_DESCRIPTIONS = {
  400: 'The request is not valid',
  401: 'Missing or invalid credentials',
  403: 'You can see this resource but may not do this',
  404: 'Not found, or not visible to you',
  409: 'Conflicts with the current state',
  412: 'The note has changed since the version in If-Match',
  413: 'The request body is too large',
  428: 'The If-Match header is missing',
  429: 'Too many attempts',
} as const;

/**
 * Describes error responses for a route. Usage:
 * `responses: { 200: jsonResponse('The note', noteSchema), ...problemResponses(401, 404) }`
 */
export function problemResponses(
  ...statuses: (keyof typeof PROBLEM_DESCRIPTIONS)[]
): Record<string, ResponseConfig> {
  return Object.fromEntries(
    statuses.map((status) => [
      String(status),
      {
        description: PROBLEM_DESCRIPTIONS[status],
        content: { 'application/problem+json': { schema: problemSchema } },
      },
    ]),
  );
}

/** Describes a JSON success response. */
export function jsonResponse(description: string, schema: z.ZodType): ResponseConfig {
  return { description, content: { 'application/json': { schema } } };
}

/** Describes a required JSON request body, for `request: { body: jsonRequest(schema) }`. */
export function jsonRequest(schema: z.ZodType) {
  return { required: true, content: { 'application/json': { schema } } };
}

/** The signature every module's `register<Name>Paths` function has. */
export type RegisterPaths = (registry: OpenAPIRegistry) => void;
