/**
 * The last two handlers in the app: one for unknown routes, one that turns any thrown error into a
 * problem+json response. Express 5 sends errors from async handlers here too, so route handlers
 * need no try/catch.
 */
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from 'pino';
import { isInvalidTextError } from '../db/errors.js';
import { ProblemError, problems } from './problem.js';

/** Answers any request that no route matched. */
export const notFoundHandler: RequestHandler = () => {
  throw problems.notFound('Route');
};

/** Reads the fields that Express and its body parser add to the errors they raise. */
function httpErrorInfo(error: unknown): { status?: unknown; type?: unknown } {
  return typeof error === 'object' && error !== null ? error : {};
}

/** Maps any thrown value to the problem the client should see. */
export function toProblem(error: unknown): ProblemError {
  if (error instanceof ProblemError) return error;

  const { status, type } = httpErrorInfo(error);
  if (type === 'entity.parse.failed') {
    return problems.validation([{ path: '', message: 'Malformed JSON' }]);
  }
  if (type === 'entity.too.large') return problems.payloadTooLarge();
  // Other client mistakes that Express detects itself, such as a bad percent-encoding in the URL
  // or an unsupported charset. The original message is dropped because it can echo the input.
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return problems.validation([{ path: '', message: 'The request could not be read' }]);
  }
  if (isInvalidTextError(error)) {
    return problems.validation([{ path: '', message: 'Text must not contain NUL characters' }]);
  }
  return problems.internal();
}

/**
 * Creates the error handler. Unexpected errors are logged in full, while the client gets only a
 * generic message, because error text can contain SQL or other internals.
 */
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  // Express recognises an error handler by its four parameters, so `next` has to be declared.
  return (error: unknown, req, res, next) => {
    const problem = toProblem(error);
    if (problem.status >= 500) {
      logger.error({ err: error, method: req.method, path: req.path }, 'Unhandled error');
    }
    if (res.headersSent) {
      // Too late for a clean response. Express's default handler closes the connection.
      next(error);
      return;
    }
    res
      .status(problem.status)
      .set(problem.headers)
      .type('application/problem+json')
      .send(JSON.stringify(problem.toBody()));
  };
}
