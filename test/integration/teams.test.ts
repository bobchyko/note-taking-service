/**
 * The teams endpoints: creating, listing, reading, renaming and deleting a team, and who may do
 * each. Rules under test are from ADR 0009.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memberships, notes, teams } from '../../src/db/schema.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
import { createNote, createTeam, createUser } from '../helpers/factories.js';

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

/** A team with one admin and one plain member, plus a user who is in neither. */
async function setup() {
  const admin = await createUser(t.db);
  const member = await createUser(t.db);
  const outsider = await createUser(t.db);
  const team = await createTeam(t.db, { name: 'Original', admins: [admin], members: [member] });
  return { admin, member, outsider, team, path: `/teams/${team.id}` };
}

describe('POST /teams', () => {
  it('makes the creator an admin, so the new team can be managed', async () => {
    const user = await createUser(t.db);
    const res = await t.as(user).post('/teams', { name: '  Team Red  ' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      name: 'Team Red',
      role: 'admin',
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    // Read back through the API, which proves that the membership was stored too.
    expect((await t.as(user).get(`/teams/${res.body.id}`)).body).toEqual(res.body);
  });

  it('accepts names of 1 to 100 characters and no unknown fields', async () => {
    const user = await createUser(t.db);
    expect((await t.as(user).post('/teams', { name: 'x'.repeat(100) })).status).toBe(201);
    const invalid = [{}, { name: '' }, { name: '   ' }, { name: 'x'.repeat(101) }, { name: 5 }];
    for (const body of [...invalid, { name: 'ok', role: 'admin' }]) {
      expectProblem(await t.as(user).post('/teams', body), 400, 'VALIDATION_ERROR');
    }
  });
});

describe('GET /teams', () => {
  it("lists only the caller's teams, with their role in each, by name", async () => {
    const user = await createUser(t.db);
    const other = await createUser(t.db);
    const second = await createTeam(t.db, { name: 'B', admins: [other], members: [user] });
    const first = await createTeam(t.db, { name: 'A', admins: [user] });
    await createTeam(t.db, { name: 'Not theirs', admins: [other] });

    const res = await t.as(user).get('/teams');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ id: first.id, name: 'A', role: 'admin' }),
      expect.objectContaining({ id: second.id, name: 'B', role: 'member' }),
    ]);
  });

  it('is empty for a user without teams', async () => {
    const res = await t.as(await createUser(t.db)).get('/teams');
    expect(res.body).toEqual({ items: [] });
  });
});

describe('GET /teams/:teamId', () => {
  it("shows the team and the caller's own role to every member", async () => {
    const { admin, member, team, path } = await setup();
    const expected = {
      id: team.id,
      name: 'Original',
      createdAt: team.createdAt.toISOString(),
      updatedAt: team.updatedAt.toISOString(),
    };
    expect((await t.as(admin).get(path)).body).toEqual({ ...expected, role: 'admin' });
    expect((await t.as(member).get(path)).body).toEqual({ ...expected, role: 'member' });
  });
});

describe('PATCH /teams/:teamId', () => {
  it('lets an admin rename the team', async () => {
    const { admin, member, team, path } = await setup();
    const res = await t.as(admin).patch(path, { name: 'Renamed' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: team.id, name: 'Renamed', role: 'admin' });
    expect((await t.as(member).get(path)).body.name).toBe('Renamed');
  });

  it('forbids a plain member and changes nothing', async () => {
    const { member, path } = await setup();
    expectProblem(await t.as(member).patch(path, { name: 'Mine now' }), 403, 'FORBIDDEN');
    expect((await t.as(member).get(path)).body.name).toBe('Original');
  });

  it('validates the body', async () => {
    const { admin, path } = await setup();
    expectProblem(await t.as(admin).patch(path, {}), 400, 'VALIDATION_ERROR');
    expectProblem(await t.as(admin).patch(path, { name: '' }), 400, 'VALIDATION_ERROR');
  });
});

describe('DELETE /teams/:teamId', () => {
  it('deletes the memberships and every note with the team, and nothing of other teams', async () => {
    const { admin, member, team, path } = await setup();
    await createNote(t.db, team, member, { visibility: 'private' });
    await createNote(t.db, team, admin, { visibility: 'team' });
    const otherTeam = await createTeam(t.db, { admins: [admin] });
    const otherNote = await createNote(t.db, otherTeam, admin);

    const res = await t.as(admin).delete(path);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');

    expectProblem(await t.as(admin).get(path), 404, 'NOT_FOUND');
    expect(await t.db.$count(teams, eq(teams.id, team.id))).toBe(0);
    expect(await t.db.$count(memberships, eq(memberships.teamId, team.id))).toBe(0);
    expect(await t.db.$count(notes, eq(notes.teamId, team.id))).toBe(0);
    expect((await t.as(admin).get(`/teams/${otherTeam.id}`)).status).toBe(200);
    expect(await t.db.$count(notes, eq(notes.id, otherNote.id))).toBe(1);
  });

  it('forbids a plain member', async () => {
    const { member, path } = await setup();
    expectProblem(await t.as(member).delete(path), 403, 'FORBIDDEN');
    expect((await t.as(member).get(path)).status).toBe(200);
  });
});

describe('access to a team', () => {
  it('needs a login', async () => {
    const { path } = await setup();
    const { anonymous } = t;
    const requests = [
      anonymous.get('/teams'),
      anonymous.post('/teams', { name: 'x' }),
      anonymous.get(path),
      anonymous.patch(path, { name: 'x' }),
      anonymous.delete(path),
    ];
    for (const req of requests) expectProblem(await req, 401, 'UNAUTHENTICATED');
  });

  it('answers outsiders exactly as if the team did not exist', async () => {
    const { outsider, path } = await setup();
    const client = t.as(outsider);
    const missing = await client.get(`/teams/${randomUUID()}`);
    // The invalid body shows that membership is checked before the body is.
    const requests = [client.get(path), client.patch(path, { bad: 1 }), client.delete(path)];
    for (const req of requests) {
      const res = await req;
      expectProblem(res, 404, 'NOT_FOUND');
      expect(res.body).toEqual(missing.body);
    }
  });

  it('answers a malformed team ID with 400', async () => {
    const user = await createUser(t.db);
    expectProblem(await t.as(user).get('/teams/not-a-uuid'), 400, 'VALIDATION_ERROR');
  });
});
