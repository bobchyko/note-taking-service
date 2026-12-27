/** GET /healthz: tells Docker, or a load balancer, whether this instance can serve requests. */
import { sql } from 'drizzle-orm';
import type { RequestHandler } from 'express';
import type { AppDeps } from '../deps.js';
import { jsonResponse, type RegisterPaths } from './openapi.js';
import { z } from './zod.js';

/**
 * Runs a trivial query, because an instance without its database cannot answer anything useful.
 * The endpoint is public, so a failure says only "unavailable"; the reason goes to the log.
 */
export function createHealthHandler({ db, logger }: AppDeps): RequestHandler {
  return async (_req, res) => {
    try {
      await db.execute(sql`select 1`);
      res.json({ status: 'ok' });
    } catch (error) {
      logger.error({ err: error }, 'Health check failed');
      res.status(503).json({ status: 'unavailable' });
    }
  };
}

/** Documents the endpoint. */
export const registerHealthPaths: RegisterPaths = (registry) => {
  registry.registerPath({
    method: 'get',
    path: '/healthz',
    tags: ['Operations'],
    summary: 'Check that the service and its database are up',
    responses: {
      200: jsonResponse('Healthy', z.object({ status: z.literal('ok') })),
      503: jsonResponse(
        'The database is unreachable',
        z.object({ status: z.literal('unavailable') }),
      ),
    },
  });
};
