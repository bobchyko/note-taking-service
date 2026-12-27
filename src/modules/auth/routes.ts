/**
 * Routes for accounts and login, mounted at /api/v1 by src/app.ts:
 * POST /auth/register, POST /auth/login, POST /auth/logout and GET /me.
 */
import { Router } from 'express';
import type { AppDeps } from '../../deps.js';
import { createAuthRateLimiter } from '../../http/rate-limit.js';
import { getAuth, requireAuth } from '../../http/require-auth.js';
import { jsonBody, parseBody } from '../../http/validate.js';
import { loginBodySchema, registerBodySchema } from './schemas.js';
import { login, logout, register } from './service.js';

/** Creates the auth router. Register and login are the only API routes that need no token. */
export function createAuthRouter(deps: AppDeps): Router {
  const router = Router();

  // The limiters come first, so a blocked client cannot make us parse a body or hash a password.
  // Each endpoint has its own, so failed logins do not use up the allowance for registering.
  router.post('/auth/register', createAuthRateLimiter(deps.config), jsonBody, async (req, res) => {
    const body = parseBody(req, registerBodySchema);
    res.status(201).json(await register(deps, body));
  });

  // Counts failures only: colleagues behind one office IP address can all log in.
  router.post(
    '/auth/login',
    createAuthRateLimiter(deps.config, { onlyFailures: true }),
    jsonBody,
    async (req, res) => {
      const body = parseBody(req, loginBodySchema);
      res.json(await login(deps, body));
    },
  );

  router.post('/auth/logout', requireAuth(deps), async (_req, res) => {
    await logout(deps, getAuth(res).tokenHash);
    res.status(204).end();
  });

  router.get('/me', requireAuth(deps), (_req, res) => {
    // Only `user`: the rest of the auth context includes the token hash.
    res.json(getAuth(res).user);
  });

  return router;
}
