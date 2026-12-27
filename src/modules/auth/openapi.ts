/** OpenAPI descriptions of the auth endpoints. Called from src/openapi-document.ts. */
import {
  API_PREFIX,
  bearerSecurity,
  jsonRequest,
  jsonResponse,
  problemResponses,
  type RegisterPaths,
} from '../../http/openapi.js';
import { loginBodySchema, loginResponseSchema, registerBodySchema, userSchema } from './schemas.js';

const tags = ['Auth'];

/** Registers the auth paths. Keep the statuses in step with routes.ts and service.ts. */
export const registerAuthPaths: RegisterPaths = (registry) => {
  registry.registerPath({
    method: 'post',
    path: `${API_PREFIX}/auth/register`,
    tags,
    summary: 'Create an account',
    description: 'Emails are unique, ignoring case. Log in afterwards to get a token.',
    request: { body: jsonRequest(registerBodySchema) },
    responses: {
      201: jsonResponse('The new user', userSchema),
      ...problemResponses(400, 409, 413, 429),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${API_PREFIX}/auth/login`,
    tags,
    summary: 'Log in with email and password',
    description:
      'Returns a bearer token. An unknown email and a wrong password give the same error. ' +
      'Repeated failures are rate-limited.',
    request: { body: jsonRequest(loginBodySchema) },
    responses: {
      200: jsonResponse('The token and the user it belongs to', loginResponseSchema),
      ...problemResponses(400, 401, 413, 429),
    },
  });

  registry.registerPath({
    method: 'post',
    path: `${API_PREFIX}/auth/logout`,
    tags,
    summary: 'Revoke the current token',
    description: 'Takes effect immediately. Other sessions of the same user stay logged in.',
    security: bearerSecurity,
    responses: { 204: { description: 'Logged out' }, ...problemResponses(401) },
  });

  registry.registerPath({
    method: 'get',
    path: `${API_PREFIX}/me`,
    tags,
    summary: 'Get the logged-in user',
    security: bearerSecurity,
    responses: { 200: jsonResponse('The user', userSchema), ...problemResponses(401) },
  });
};
