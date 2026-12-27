/**
 * HTTP errors in the standard "problem details" format (RFC 9457).
 *
 * Code anywhere below the HTTP layer throws a ProblemError; the error handler in
 * error-handler.ts turns it into the response. Use the `problems` factories instead of the
 * constructor, so each error has one status, code and wording across the API.
 */
import { STATUS_CODES } from 'node:http';

/** Machine-readable error codes. Clients should branch on these, not on `detail`. */
export const PROBLEM_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'FORBIDDEN',
  'NOT_FOUND',
  'USER_NOT_FOUND',
  'EMAIL_TAKEN',
  'ALREADY_MEMBER',
  'LAST_ADMIN',
  'INVALID_CURSOR',
  'PRECONDITION_REQUIRED',
  'PRECONDITION_FAILED',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'PAYLOAD_TOO_LARGE',
] as const;
export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** One invalid field. `path` is dotted, such as `title`; empty means the whole input. */
export interface FieldError {
  path: string;
  message: string;
}

/** The JSON body of every error response. */
export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: ProblemCode;
  errors?: FieldError[];
}

/** An error with a fixed HTTP response. Its `detail` is shown to the client. */
export class ProblemError extends Error {
  override readonly name = 'ProblemError';
  readonly status: number;
  readonly code: ProblemCode;
  readonly errors: FieldError[] | undefined;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    code: ProblemCode,
    detail: string,
    options: { errors?: FieldError[]; headers?: Record<string, string> } = {},
  ) {
    super(detail);
    this.status = status;
    this.code = code;
    this.errors = options.errors;
    this.headers = options.headers ?? {};
  }

  /**
   * The response body. RFC 9457 defines the type `about:blank` as "nothing beyond the HTTP status",
   * with the status text as title. The `code` field carries the specific meaning.
   */
  toBody(): ProblemBody {
    return {
      type: 'about:blank',
      title: STATUS_CODES[this.status] ?? 'Error',
      status: this.status,
      detail: this.message,
      code: this.code,
      ...(this.errors && { errors: this.errors }),
    };
  }
}

/** HTTP requires a 401 to say how to authenticate. */
const BEARER_CHALLENGE = { headers: { 'WWW-Authenticate': 'Bearer' } };

/** One factory per error the API can return. Usage: `throw problems.notFound('Note')`. */
export const problems = {
  validation: (errors: FieldError[], detail = 'The request is not valid.') =>
    new ProblemError(400, 'VALIDATION_ERROR', detail, { errors }),
  invalidCursor: () =>
    new ProblemError(400, 'INVALID_CURSOR', 'The cursor is not one returned by this API.'),
  /** Missing, unknown, expired and revoked tokens all look the same to the client. */
  unauthenticated: () =>
    new ProblemError(401, 'UNAUTHENTICATED', 'A valid bearer token is required.', BEARER_CHALLENGE),
  /** Deliberately does not say whether the email or the password was wrong. */
  invalidCredentials: () =>
    new ProblemError(
      401,
      'INVALID_CREDENTIALS',
      'The email or password is incorrect.',
      BEARER_CHALLENGE,
    ),
  forbidden: (detail = 'You do not have permission to do this.') =>
    new ProblemError(403, 'FORBIDDEN', detail),
  /** Used both for "does not exist" and "exists but you may not know that" (ADR 0009). */
  notFound: (resource = 'Resource') => new ProblemError(404, 'NOT_FOUND', `${resource} not found.`),
  userNotFound: () =>
    new ProblemError(404, 'USER_NOT_FOUND', 'No registered user has this email address.'),
  emailTaken: () =>
    new ProblemError(409, 'EMAIL_TAKEN', 'An account with this email address already exists.'),
  alreadyMember: () =>
    new ProblemError(409, 'ALREADY_MEMBER', 'This user is already a member of the team.'),
  lastAdmin: () =>
    new ProblemError(
      409,
      'LAST_ADMIN',
      'A team needs at least one admin. Make another member an admin first.',
    ),
  preconditionFailed: () =>
    new ProblemError(
      412,
      'PRECONDITION_FAILED',
      'The note has changed since you read it. Fetch it again and reapply your edit.',
    ),
  payloadTooLarge: () =>
    new ProblemError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.'),
  preconditionRequired: () =>
    new ProblemError(
      428,
      'PRECONDITION_REQUIRED',
      'Send an If-Match header with the ETag of the version you are editing.',
    ),
  rateLimited: () =>
    new ProblemError(429, 'RATE_LIMITED', 'Too many attempts. Please try again later.'),
  internal: () => new ProblemError(500, 'INTERNAL_ERROR', 'Something went wrong on our side.'),
};
