/**
 * Builds the Express application: shared middleware, the API modules, the docs, error handling.
 *
 * `createApp` does no I/O and starts no listener. server.ts runs it for real, and tests pass it to
 * supertest with a database of their own.
 */
import express, { type Express, type Router } from 'express';
import helmet from 'helmet';
import type { SerializedRequest } from 'pino';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import type { AppDeps } from './deps.js';
import { createErrorHandler, notFoundHandler } from './http/error-handler.js';
import { createHealthHandler } from './http/health.js';
import { API_PREFIX } from './http/openapi.js';
import { createAuditRouter } from './modules/audit/routes.js';
import { createAuthRouter } from './modules/auth/routes.js';
import { createMembersRouter } from './modules/members/routes.js';
import { createNotesRouter } from './modules/notes/routes.js';
import { createTeamsRouter } from './modules/teams/routes.js';
import { createOpenApiDocument } from './openapi-document.js';

/**
 * Every API router with the path it is mounted at. This is separate from `createApp` so that a test
 * can list all routes and check that each one is documented; Express itself does not expose the
 * path of a mounted router.
 */
export function createApiMounts(deps: AppDeps): { path: string; router: Router }[] {
  return [
    // Contains /auth/* and /me.
    { path: API_PREFIX, router: createAuthRouter(deps) },
    { path: `${API_PREFIX}/teams`, router: createTeamsRouter(deps) },
    // Nested under the team, so a request cannot reach any of these without naming one.
    { path: `${API_PREFIX}/teams/:teamId/members`, router: createMembersRouter(deps) },
    { path: `${API_PREFIX}/teams/:teamId/notes`, router: createNotesRouter(deps) },
    { path: `${API_PREFIX}/teams/:teamId/audit-events`, router: createAuditRouter(deps) },
  ];
}

/** Creates the application from its dependencies. */
export function createApp(deps: AppDeps): Express {
  const app = express();

  // Express would add a content-hash ETag to every response. Only notes have ETags here, and they
  // carry the version number that If-Match needs (ADR 0010).
  app.set('etag', false);

  app.use(
    pinoHttp({
      logger: deps.logger,
      // Docker calls the health check every few seconds, which would bury the useful lines.
      autoLogging: { ignore: (req) => req.url === '/healthz' },
      serializers: {
        // The query string is left out because it can hold the text someone is searching for.
        req: (req: SerializedRequest) => ({
          ...req,
          url: req.url.split('?')[0],
          query: undefined,
        }),
      },
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: {
        // Helmet's default tells browsers to load assets over https. On plain http://localhost
        // that breaks Swagger UI in Safari, so the directive is removed.
        directives: { upgradeInsecureRequests: null },
      },
    }),
  );

  app.get('/healthz', createHealthHandler(deps));

  const openApiDocument = createOpenApiDocument();
  // Before the /docs mount, which would otherwise answer this path with the HTML page.
  app.get('/docs/json', (_req, res) => {
    res.json(openApiDocument);
  });
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument));

  // Responses contain private notes and tokens, so no browser or proxy may keep a copy.
  app.use(API_PREFIX, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  for (const { path, router } of createApiMounts(deps)) app.use(path, router);

  // Order matters: these only see requests and errors that nothing above has handled.
  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));
  return app;
}
