/**
 * Request validation with Zod.
 *
 * Handlers call these functions rather than using validation middleware, for two reasons: the
 * result is fully typed, and the order of checks is visible in the handler. Order matters, because
 * a non-member must get 404 before the API comments on their request body (ADR 0006).
 */
import express, { type Request, type RequestHandler } from 'express';
import type { z } from 'zod';
import { problems } from './problem.js';
import { uuidSchema, versionParamSchema } from './schemas.js';

/**
 * Largest accepted body. A note may have 50,000 characters, and JSON can spend up to six bytes on
 * each (`\u00e9`), so a valid note can reach about 300 KB.
 */
const BODY_LIMIT = '512kb';

/**
 * Parses a JSON request body into `req.body`.
 *
 * Add it to each route that takes a body, after requireAuth and requireMembership. It is not global
 * so that callers without access get their 401 or 404 first, and cannot make us parse a large body.
 */
export const jsonBody: RequestHandler = express.json({ limit: BODY_LIMIT });

/** Validates a value, throwing a 400 that lists every invalid field. */
function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw problems.validation(
    result.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  );
}

/** Validates and returns the JSON body. The route must use {@link jsonBody} first. */
export function parseBody<S extends z.ZodType>(req: Request, schema: S): z.output<S> {
  // Express 5 leaves `req.body` undefined when there is no body or it is not declared as JSON.
  if (req.body === undefined) {
    throw problems.validation([
      { path: '', message: 'Expected a JSON body with Content-Type: application/json' },
    ]);
  }
  return parse(schema, req.body);
}

/** Validates and returns the query string. Values arrive as strings, so numbers need z.coerce. */
export function parseQuery<S extends z.ZodType>(req: Request, schema: S): z.output<S> {
  return parse(schema, req.query);
}

/**
 * Returns a path parameter as a valid UUID, or throws 400. Without this, Postgres would reject the
 * malformed value and the client would see a 500.
 */
export function uuidParam(req: Request, name: string): string {
  const result = uuidSchema.safeParse(req.params[name]);
  if (!result.success) throw problems.validation([{ path: name, message: 'Invalid UUID' }]);
  return result.data;
}

/** Returns the `:version` path parameter as a number, or throws 400. */
export function versionParam(req: Request): number {
  const result = versionParamSchema.safeParse(req.params.version);
  if (!result.success) {
    throw problems.validation([{ path: 'version', message: 'Invalid version number' }]);
  }
  return result.data;
}
