/**
 * Rate limiting for the endpoints that accept a password: it slows down password guessing and mass
 * sign-ups, and limits how much expensive hashing one client can cause (ADR 0008).
 */
import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AppConfig } from '../config.js';
import { problems } from './problem.js';

/**
 * Creates a limiter with its own counters, per client IP. Call it once per endpoint while building
 * the router, and put it before {@link jsonBody}.
 *
 * With `onlyFailures`, successful requests stop counting once they finish, so an office behind one IP
 * address can log in freely while repeated wrong passwords are still stopped. The library counts
 * each request on arrival and subtracts it afterwards, so requests still in progress do count. The
 * limit therefore also caps simultaneous logins, and with them simultaneous hashing.
 *
 * Counters live in this process's memory. Running several instances would multiply the limit, and
 * would call for a shared store.
 */
export function createAuthRateLimiter(
  config: AppConfig,
  options: { onlyFailures?: boolean } = {},
): RequestHandler {
  return rateLimit({
    limit: config.authRateLimit.max,
    windowMs: config.authRateLimit.windowMs,
    skipSuccessfulRequests: options.onlyFailures ?? false,
    // Sends the current RateLimit headers. Retry-After is added on a 429.
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // Hands over to the error handler, so a 429 has the same format as every other error.
    handler: (_req, _res, next) => {
      next(problems.rateLimited());
    },
  });
}
