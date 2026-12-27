/**
 * Assembles the OpenAPI document from every module's registered paths. Served at /docs/json and
 * exported to docs/openapi.json by `npm run openapi:export`.
 */
import { OpenApiGeneratorV31, OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import { registerHealthPaths } from './http/health.js';
import { BEARER_SCHEME } from './http/openapi.js';
import { registerAuditPaths } from './modules/audit/openapi.js';
import { registerAuthPaths } from './modules/auth/openapi.js';
import { registerMembersPaths } from './modules/members/openapi.js';
import { registerNotesPaths } from './modules/notes/openapi.js';
import { registerTeamsPaths } from './modules/teams/openapi.js';

/** Builds the document. Needs no database or configuration, so scripts and tests can call it. */
export function createOpenApiDocument() {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', BEARER_SCHEME, {
    type: 'http',
    scheme: 'bearer',
    description: 'The `token` returned by POST /api/v1/auth/login.',
  });
  registerAuthPaths(registry);
  registerTeamsPaths(registry);
  registerMembersPaths(registry);
  registerNotesPaths(registry);
  registerAuditPaths(registry);
  registerHealthPaths(registry);

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Note-taking service',
      version: '1.0.0',
      description:
        'Capture notes and share them within a team. ' +
        'Log in, then paste the returned token into "Authorize" to try the other endpoints.',
    },
    // Relative, so "Try it out" in Swagger UI calls whichever host served the page.
    servers: [{ url: '/' }],
  });
}

/** The exact text of docs/openapi.json. Shared by the export script and the test for staleness. */
export function renderOpenApiJson(): string {
  return `${JSON.stringify(createOpenApiDocument(), null, 2)}\n`;
}
