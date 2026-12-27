/**
 * Authentication middleware: works out who is calling from the bearer token (ADR 0008).
 */
import { and, eq, gt } from 'drizzle-orm';
import type { RequestHandler, Response } from 'express';
import { sessions, users } from '../db/schema.js';
import type { AppDeps } from '../deps.js';
import { hashToken } from '../security/token.js';
import { problems } from './problem.js';

/** The logged-in user and the session they are using. Contains no password hash. */
export interface AuthContext {
  user: { id: string; email: string; displayName: string; createdAt: Date };
  /** Identifies the current session, so that logout can delete exactly this one. */
  tokenHash: string;
}

/** `Bearer <token>`. HTTP says the scheme name ignores case. */
const BEARER_PATTERN = /^Bearer +([\w.~+/-]+=*) *$/i;

/**
 * Creates middleware that rejects a request with 401 unless it carries a live session token.
 * Handlers after it read the result with {@link getAuth}.
 */
export function requireAuth(deps: Pick<AppDeps, 'db'>): RequestHandler {
  return async (req, res, next) => {
    const token = BEARER_PATTERN.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw problems.unauthenticated();

    // Runs on every request, which is what makes logout immediate. The lookup is by primary key,
    // and expired sessions are filtered out here, so nothing depends on a cleanup job.
    const tokenHash = hashToken(token);
    const [user] = await deps.db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        createdAt: users.createdAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())));
    if (!user) throw problems.unauthenticated();

    const auth: AuthContext = { user, tokenHash };
    // `res.locals` is Express's place for data that belongs to one request.
    res.locals.auth = auth;
    next();
  };
}

/** Returns the caller. Throws if the route forgot requireAuth, which is a programming error. */
export function getAuth(res: Response): AuthContext {
  const auth = res.locals.auth as AuthContext | undefined;
  if (!auth) throw new Error('getAuth() needs requireAuth() earlier in the route');
  return auth;
}
