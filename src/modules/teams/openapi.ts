/** OpenAPI descriptions of the teams endpoints. Called from src/openapi-document.ts. */
import {
  API_PREFIX,
  bearerSecurity,
  jsonRequest,
  jsonResponse,
  problemResponses,
  type RegisterPaths,
} from '../../http/openapi.js';
import { idParamSchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';
import { teamInputSchema, teamListSchema, teamSchema } from './schemas.js';

const TEAMS_PATH = `${API_PREFIX}/teams`;
const TEAM_PATH = `${TEAMS_PATH}/{teamId}`;
const teamParams = z.object({ teamId: idParamSchema });

/** Registers the teams paths. */
export const registerTeamsPaths: RegisterPaths = (registry) => {
  // Shared by every route below: all of them need a login.
  const common = { tags: ['Teams'], security: bearerSecurity };

  registry.registerPath({
    ...common,
    method: 'post',
    path: TEAMS_PATH,
    summary: 'Create a team',
    description: 'The caller becomes its first admin.',
    request: { body: jsonRequest(teamInputSchema) },
    responses: {
      201: jsonResponse('The new team', teamSchema),
      ...problemResponses(400, 401, 413),
    },
  });

  registry.registerPath({
    ...common,
    method: 'get',
    path: TEAMS_PATH,
    summary: 'List your teams',
    description: 'Only teams the caller belongs to, sorted by name.',
    responses: { 200: jsonResponse('Your teams', teamListSchema), ...problemResponses(401) },
  });

  registry.registerPath({
    ...common,
    method: 'get',
    path: TEAM_PATH,
    summary: 'Get a team',
    request: { params: teamParams },
    responses: { 200: jsonResponse('The team', teamSchema), ...problemResponses(400, 401, 404) },
  });

  registry.registerPath({
    ...common,
    method: 'patch',
    path: TEAM_PATH,
    summary: 'Rename a team',
    description: 'Admins only.',
    request: { params: teamParams, body: jsonRequest(teamInputSchema) },
    responses: {
      200: jsonResponse('The updated team', teamSchema),
      ...problemResponses(400, 401, 403, 404, 413),
    },
  });

  registry.registerPath({
    ...common,
    method: 'delete',
    path: TEAM_PATH,
    summary: 'Delete a team',
    description:
      'Admins only. Permanently deletes the team and all of its notes, including private ones.',
    request: { params: teamParams },
    responses: {
      204: { description: 'The team was deleted' },
      ...problemResponses(400, 401, 403, 404),
    },
  });
};
