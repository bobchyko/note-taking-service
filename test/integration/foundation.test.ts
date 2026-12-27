/**
 * Proves the parts every module builds on, against a real database: startup, authentication, the
 * membership check, error handling and migrations.
 *
 * It adds small probe routes to its own Express app, so it does not depend on any module.
 */
import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/db/client.js';
import { migrateDatabase } from '../../src/db/migrate.js';
import { memberships, notes, teams } from '../../src/db/schema.js';
import { createErrorHandler, toProblem } from '../../src/http/error-handler.js';
import { createHealthHandler } from '../../src/http/health.js';
import { createAuthRateLimiter } from '../../src/http/rate-limit.js';
import { getAuth, requireAuth } from '../../src/http/require-auth.js';
import { getMembership, requireMembership } from '../../src/http/require-membership.js';
import { jsonBody, parseBody, parseQuery } from '../../src/http/validate.js';
import { z } from '../../src/http/zod.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
import { createTestDatabase } from '../helpers/database.js';
import { createNote, createSession, createTeam, createUser } from '../helpers/factories.js';

let t: TestApp;
let probe: Express;

beforeAll(async () => {
  t = await createTestApp();
  probe = express();
  probe.get('/me', requireAuth(t.deps), (_req, res) => {
    res.json(getAuth(res));
  });
  probe.post(
    '/teams/:teamId/things/:thingId',
    requireAuth(t.deps),
    requireMembership(t.deps),
    jsonBody,
    (req, res) => {
      const body = parseBody(req, z.strictObject({ name: z.string().min(1) }));
      res.json({ ...getMembership(res), body });
    },
  );
  probe.get('/query', (req, res) => {
    res.json(parseQuery(req, z.strictObject({ limit: z.coerce.number().int() })));
  });
  probe.use(createErrorHandler(t.deps.logger));
});

afterAll(() => t.close());

describe('the running app', () => {
  it('reports healthy when the database answers', async () => {
    const res = await request(t.app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('reports unavailable when the database does not answer', async () => {
    // Port 1 refuses connections.
    const { db, pool } = createDatabase('postgres://nobody@127.0.0.1:1/none', {
      onIdleError: () => undefined,
    });
    const app = express().get('/healthz', createHealthHandler({ ...t.deps, db }));
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable' });
    await pool.end();
  });

  it('serves the OpenAPI document and Swagger UI, usable over plain http', async () => {
    const json = await request(t.app).get('/docs/json');
    expect(json.body).toMatchObject({ openapi: '3.1.0', paths: { '/healthz': {} } });

    const page = await request(t.app).get('/docs/');
    expect(page.status).toBe(200);
    expect(page.text).toContain('swagger-ui');
    expect(page.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
  });

  it('answers unknown routes with a 404 problem', async () => {
    expectProblem(await t.anonymous.get('/nowhere'), 404, 'NOT_FOUND');
  });

  it('answers a badly encoded URL with 400, not 500', async () => {
    const user = await createUser(t.db);
    const res = await request(probe)
      .post('/teams/%ZZ/things/1')
      .set('Authorization', `Bearer ${user.token}`);
    expectProblem(res, 400, 'VALIDATION_ERROR');
  });
});

describe('requireAuth', () => {
  const callMe = (authorization?: string) => {
    const test = request(probe).get('/me');
    return authorization === undefined ? test : test.set('Authorization', authorization);
  };

  it('identifies the caller without exposing the password hash', async () => {
    const user = await createUser(t.db, { displayName: 'Ada' });
    const res = await callMe(`Bearer ${user.token}`);
    expect(res.status).toBe(200);
    expect(res.body.user).toEqual({
      id: user.id,
      email: user.email,
      displayName: 'Ada',
      createdAt: user.createdAt.toISOString(),
    });
  });

  it('accepts the scheme name in any case', async () => {
    const user = await createUser(t.db);
    expect((await callMe(`bearer ${user.token}`)).status).toBe(200);
  });

  it('rejects missing, malformed and unknown tokens', async () => {
    const user = await createUser(t.db);
    for (const header of [undefined, '', 'Bearer', `Basic ${user.token}`, 'Bearer unknown']) {
      const res = await callMe(header);
      expectProblem(res, 401, 'UNAUTHENTICATED');
      expect(res.headers['www-authenticate']).toBe('Bearer');
    }
  });

  it('rejects an expired session', async () => {
    const user = await createUser(t.db);
    const token = await createSession(t.db, user.id, { expiresAt: new Date(Date.now() - 1000) });
    expectProblem(await callMe(`Bearer ${token}`), 401, 'UNAUTHENTICATED');
  });
});

describe('requireMembership and the order of checks', () => {
  const call = (teamId: string, thingId: string, token?: string) => {
    const test = request(probe).post(`/teams/${teamId}/things/${thingId}`);
    return token === undefined ? test : test.set('Authorization', `Bearer ${token}`);
  };

  it('gives handlers the team and the role', async () => {
    const admin = await createUser(t.db);
    const team = await createTeam(t.db, { name: 'Ours', admins: [admin] });
    const res = await call(team.id, randomUUID(), admin.token).send({ name: 'x' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      team: { id: team.id, name: 'Ours' },
      role: 'admin',
      body: { name: 'x' },
    });
  });

  it('gives an outsider the same answer for a real team and a missing one', async () => {
    const outsider = await createUser(t.db);
    const team = await createTeam(t.db, { admins: [await createUser(t.db)] });
    const real = await call(team.id, randomUUID(), outsider.token).send({ name: 'x' });
    const missing = await call(randomUUID(), randomUUID(), outsider.token).send({ name: 'x' });
    expectProblem(real, 404, 'NOT_FOUND');
    expect(real.body).toEqual(missing.body);
  });

  it('checks the token, then the IDs, then membership, then the body', async () => {
    const outsider = await createUser(t.db);
    const member = await createUser(t.db);
    const team = await createTeam(t.db, { members: [member] });
    const malformed = '{"name":';
    const send = (teamId: string, thingId: string, token?: string) =>
      call(teamId, thingId, token).type('json').send(malformed);

    expectProblem(await send('not-a-uuid', 'x'), 401, 'UNAUTHENTICATED');
    expectProblem(await send('not-a-uuid', 'x', outsider.token), 400, 'VALIDATION_ERROR');
    expectProblem(await send(team.id, 'not-a-uuid', outsider.token), 400, 'VALIDATION_ERROR');
    expectProblem(await send(team.id, randomUUID(), outsider.token), 404, 'NOT_FOUND');
    expectProblem(await send(team.id, randomUUID(), member.token), 400, 'VALIDATION_ERROR');
  });

  it('explains what is wrong with a body, and rejects missing and oversized ones', async () => {
    const member = await createUser(t.db);
    const team = await createTeam(t.db, { members: [member] });
    const send = () => call(team.id, randomUUID(), member.token);

    const invalid = await send().send({ name: '' });
    expectProblem(invalid, 400, 'VALIDATION_ERROR');
    expect(invalid.body.errors).toEqual([{ path: 'name', message: expect.any(String) }]);

    expectProblem(await send(), 400, 'VALIDATION_ERROR');
    expectProblem(await send().send({ name: 'x'.repeat(600_000) }), 413, 'PAYLOAD_TOO_LARGE');
  });

  it('validates query strings', async () => {
    expect((await request(probe).get('/query?limit=5')).body).toEqual({ limit: 5 });
    expectProblem(await request(probe).get('/query?limit=5&limit=6'), 400, 'VALIDATION_ERROR');
  });
});

describe('rate limiting', () => {
  it('answers 429 in the standard error format once the limit is passed', async () => {
    const config = { ...t.deps.config, authRateLimit: { max: 2, windowMs: 60_000 } };
    const app = express();
    app.get('/limited', createAuthRateLimiter(config), (_req, res) => {
      res.sendStatus(204);
    });
    app.use(createErrorHandler(t.deps.logger));

    expect((await request(app).get('/limited')).status).toBe(204);
    expect((await request(app).get('/limited')).status).toBe(204);
    const res = await request(app).get('/limited');
    expectProblem(res, 429, 'RATE_LIMITED');
    // Whole seconds, so that a client knows how long to wait.
    expect(res.headers['retry-after']).toMatch(/^[1-9]\d*$/);
  });
});

describe('database', () => {
  it('migrates an empty database once, even when two instances start together', async () => {
    const database = await createTestDatabase({ empty: true });
    const pools = [1, 2].map(() => new pg.Pool({ connectionString: database.url }));
    try {
      await Promise.all(pools.map((pool) => migrateDatabase(pool)));
      const result = await pools[0]?.query('select count(*)::int as count from notes');
      expect(result?.rows).toEqual([{ count: 0 }]);
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
      await database.drop();
    }
  });

  it('refuses values the application should never write', async () => {
    const user = await createUser(t.db);
    const team = await createTeam(t.db, { members: [user] });
    await expect(createNote(t.db, team, user, { version: 0 })).rejects.toThrow();
    await expect(createNote(t.db, team, user, { visibility: 'public' as never })).rejects.toThrow();
    await expect(createUser(t.db, { email: 'Upper@example.com' })).rejects.toThrow();
  });

  it('reports a NUL character, which Postgres cannot store, as a client error', async () => {
    const user = await createUser(t.db);
    const team = await createTeam(t.db, { members: [user] });
    const error: unknown = await createNote(t.db, team, user, { title: 'a\0b' }).catch(
      (reason: unknown) => reason,
    );
    expect(toProblem(error)).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
  });

  it('deletes memberships and notes with their team', async () => {
    const user = await createUser(t.db);
    const team = await createTeam(t.db, { admins: [user] });
    await createNote(t.db, team, user);
    await t.db.delete(teams).where(eq(teams.id, team.id));
    expect(await t.db.$count(notes, eq(notes.teamId, team.id))).toBe(0);
    expect(await t.db.$count(memberships, eq(memberships.teamId, team.id))).toBe(0);
  });

  it('keeps a note when its author leaves the team', async () => {
    const user = await createUser(t.db);
    const team = await createTeam(t.db, { members: [user] });
    const note = await createNote(t.db, team, user);
    await t.db.delete(memberships).where(eq(memberships.userId, user.id));
    expect(await t.db.$count(notes, eq(notes.id, note.id))).toBe(1);
  });
});
