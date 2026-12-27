/** OpenAPI descriptions of the members endpoints. Called from src/openapi-document.ts. */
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
import { addMemberSchema, changeRoleSchema, memberListSchema, memberSchema } from './schemas.js';

const MEMBERS_PATH = `${API_PREFIX}/teams/{teamId}/members`;
const MEMBER_PATH = `${MEMBERS_PATH}/{userId}`;
const teamParams = z.object({ teamId: idParamSchema });
const memberParams = z.object({ teamId: idParamSchema, userId: idParamSchema });

/** Registers the members paths. */
export const registerMembersPaths: RegisterPaths = (registry) => {
  // Shared by every route below: all of them need a login.
  const common = { tags: ['Members'], security: bearerSecurity };

  registry.registerPath({
    ...common,
    method: 'get',
    path: MEMBERS_PATH,
    summary: 'List the members of a team',
    description: 'Any member may call this. Longest-standing members come first.',
    request: { params: teamParams },
    responses: {
      200: jsonResponse('The members', memberListSchema),
      ...problemResponses(400, 401, 404),
    },
  });

  registry.registerPath({
    ...common,
    method: 'post',
    path: MEMBERS_PATH,
    summary: 'Add a registered user to a team',
    description:
      'Admins only. `role` is `member` unless given. Fails with `USER_NOT_FOUND` if nobody has registered with this email, and ' +
      'with `ALREADY_MEMBER` if they are already in the team.',
    request: { params: teamParams, body: jsonRequest(addMemberSchema) },
    responses: {
      201: jsonResponse('The new member', memberSchema),
      ...problemResponses(400, 401, 403, 404, 409, 413),
    },
  });

  registry.registerPath({
    ...common,
    method: 'patch',
    path: MEMBER_PATH,
    summary: "Change a member's role",
    description:
      'Admins only. Fails with `LAST_ADMIN` if it would leave the team without an admin.',
    request: { params: memberParams, body: jsonRequest(changeRoleSchema) },
    responses: {
      200: jsonResponse('The updated member', memberSchema),
      ...problemResponses(400, 401, 403, 404, 409, 413),
    },
  });

  registry.registerPath({
    ...common,
    method: 'delete',
    path: MEMBER_PATH,
    summary: 'Remove a member, or leave a team',
    description:
      'Admins may remove anyone, and every member may remove themselves. Fails with `LAST_ADMIN` ' +
      "if it would leave the team without an admin. The person's notes are kept.",
    request: { params: memberParams },
    responses: {
      204: { description: 'The member was removed' },
      ...problemResponses(400, 401, 403, 404, 409),
    },
  });
};
