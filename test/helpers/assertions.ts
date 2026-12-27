/** Assertions shared by the integration suites. */
import type { Response } from 'supertest';
import { expect } from 'vitest';
import type { ProblemCode } from '../../src/http/problem.js';

/**
 * Checks that a response is an error in the documented format, with this status and code. Using it
 * for every expected error means the format is verified on every endpoint.
 */
export function expectProblem(res: Response, status: number, code: ProblemCode): void {
  // Compared as one object, so that a failure shows the whole response.
  expect({ status: res.status, body: res.body }).toMatchObject({
    status,
    body: {
      type: expect.any(String),
      title: expect.any(String),
      detail: expect.any(String),
      status,
      code,
    },
  });
  expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
}
