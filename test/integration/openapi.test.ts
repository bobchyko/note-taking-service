/**
 * Keeps the API documentation honest: every route is described, every description has a route, and
 * the committed docs/openapi.json matches the code. Routes are registered for the documentation by
 * hand (ADR 0003), so without these tests one could be forgotten.
 */
import { readFile } from 'node:fs/promises';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOpenApiDocument, renderOpenApiJson } from '../../src/openapi-document.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { listApiRoutes } from '../helpers/routes.js';

/** The parts of an OpenAPI operation these tests look at. */
interface Operation {
  security?: Record<string, string[]>[];
  parameters?: { name: string; in: string; required?: boolean; schema?: { example?: unknown } }[];
  responses?: Record<string, unknown>;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

/** The only API routes that work without a token. */
const PUBLIC_ROUTES = ['POST /api/v1/auth/login', 'POST /api/v1/auth/register'];

/** Every documented API operation, keyed like `GET /api/v1/me`. */
function documentedOperations(): Map<string, Operation> {
  const operations = new Map<string, Operation>();
  for (const [path, item] of Object.entries(createOpenApiDocument().paths ?? {})) {
    if (!path.startsWith('/api/v1')) continue;
    for (const [method, operation] of Object.entries(item as Record<string, Operation>)) {
      // A path item can also hold keys that are not methods, such as `parameters`.
      if (METHODS.includes(method)) operations.set(`${method.toUpperCase()} ${path}`, operation);
    }
  }
  return operations;
}

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

describe('OpenAPI document', () => {
  it('describes every mounted route, and nothing else', () => {
    const mounted = listApiRoutes(t.deps).map((r) => `${r.method.toUpperCase()} ${r.path}`);
    // Guards against both lists being empty, which would also be "equal".
    expect(mounted).toContain('GET /api/v1/teams/{teamId}/notes/{noteId}');
    expect([...documentedOperations().keys()].sort()).toEqual(mounted.sort());
  });

  it('marks every route except register and login as needing a token', () => {
    const open = [...documentedOperations()]
      .filter(([, operation]) => !operation.security?.some((entry) => 'bearerAuth' in entry))
      .map(([key]) => key);
    expect(open.sort()).toEqual(PUBLIC_ROUTES);
  });

  it('documents every path parameter, and the 401 and 404 that team routes can return', () => {
    for (const [key, operation] of documentedOperations()) {
      const inPath = [...key.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      const described = (operation.parameters ?? [])
        .filter((parameter) => parameter.in === 'path')
        .map((parameter) => parameter.name);
      expect(described.sort(), key).toEqual(inPath.sort());
      if (inPath.includes('teamId')) {
        expect(Object.keys(operation.responses ?? {}), key).toEqual(
          expect.arrayContaining(['401', '404']),
        );
      }
    }
  });

  it('gives optional filters no example, because Swagger UI would send it', () => {
    // A made-up `authorId` turned the notes list empty for anyone who tried it from the docs page.
    for (const [key, operation] of documentedOperations()) {
      for (const parameter of operation.parameters ?? []) {
        if (parameter.in !== 'query' || parameter.required) continue;
        expect(parameter.schema?.example, `${key} ${parameter.name}`).toBeUndefined();
      }
    }
  });

  it('gives path parameters no example, so that Swagger UI asks for a real value', () => {
    for (const [key, operation] of documentedOperations()) {
      for (const parameter of operation.parameters ?? []) {
        if (parameter.in !== 'path') continue;
        expect(parameter.schema?.example, `${key} ${parameter.name}`).toBeUndefined();
      }
    }
  });

  it('shows an edit of one field, so that trying it does not change sharing by accident', () => {
    const { UpdateNote } = createOpenApiDocument().components?.schemas ?? {};
    expect(UpdateNote).toMatchObject({ example: { title: expect.any(String) as string } });
    expect(UpdateNote).not.toHaveProperty('example.visibility');
    expect(UpdateNote).not.toHaveProperty('example.body');
  });

  it('never suggests making someone an admin', () => {
    const { AddMemberInput, ChangeRoleInput } = createOpenApiDocument().components?.schemas ?? {};
    expect(AddMemberInput).toMatchObject({ example: { role: 'member' } });
    expect(ChangeRoleInput).toMatchObject({ example: { role: 'member' } });
  });

  it('is the document served at /docs/json', async () => {
    const res = await request(t.app).get('/docs/json');
    expect(res.status).toBe(200);
    // Compared as JSON, because the in-memory document may hold `undefined` values.
    expect(res.body).toEqual(JSON.parse(renderOpenApiJson()));
  });

  it('matches docs/openapi.json; if this fails, run `npm run openapi:export`', async () => {
    const committed = await readFile(new URL('../../docs/openapi.json', import.meta.url), 'utf8');
    expect(committed).toBe(renderOpenApiJson());
  });
});
