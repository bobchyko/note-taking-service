/**
 * The members endpoints: listing, adding, promoting and removing people, and the rule that a team
 * always keeps an admin, including when requests arrive at the same moment (ADR 0009).
 */
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Response } from 'supertest';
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
  const team = await createTeam(t.db, { admins: [admin], members: [member] });
  return { admin, member, outsider, team, path: `/teams/${team.id}/members` };
}

/** Reads a role straight from the database; undefined if the user is not in the team. */
async function roleOf(team: { id: string }, user: { id: string }): Promise<string | undefined> {
  const [row] = await t.db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.teamId, team.id), eq(memberships.userId, user.id)));
  return row?.role;
}

describe('GET /teams/:teamId/members', () => {
  it('shows every member to every member, without private account data', async () => {
    const { admin, member, path } = await setup();
    for (const caller of [admin, member]) {
      const res = await t.as(caller).get(path);
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(2);
      // toContainEqual compares all fields, so a leaked password hash would fail here.
      for (const [user, role] of [
        [admin, 'admin'],
        [member, 'member'],
      ] as const) {
        expect(res.body.items).toContainEqual({
          userId: user.id,
          email: user.email,
          displayName: user.displayName,
          role,
          joinedAt: expect.any(String),
        });
      }
    }
  });
});

describe('POST /teams/:teamId/members', () => {
  it('adds a registered user, as a plain member by default, who then has access', async () => {
    const { admin, outsider, team, path } = await setup();
    const res = await t.as(admin).post(path, { email: outsider.email });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      userId: outsider.id,
      email: outsider.email,
      displayName: outsider.displayName,
      role: 'member',
      joinedAt: expect.any(String),
    });
    expect((await t.as(outsider).get(`/teams/${team.id}`)).body.role).toBe('member');
  });

  it('can add an admin, and ignores the case of the email', async () => {
    const { admin, outsider, team, path } = await setup();
    const body = { email: outsider.email.toUpperCase(), role: 'admin' };
    expect((await t.as(admin).post(path, body)).status).toBe(201);
    expect(await roleOf(team, outsider)).toBe('admin');
  });

  it('reports an email that nobody registered with', async () => {
    const { admin, path } = await setup();
    const res = await t.as(admin).post(path, { email: 'nobody@example.com' });
    expectProblem(res, 404, 'USER_NOT_FOUND');
  });

  it('rejects someone who is already a member, without changing their role', async () => {
    const { admin, member, team, path } = await setup();
    const res = await t.as(admin).post(path, { email: member.email, role: 'admin' });
    expectProblem(res, 409, 'ALREADY_MEMBER');
    expect(await roleOf(team, member)).toBe('member');
  });

  it('gives a plain member the same 403 whether or not the email is registered', async () => {
    // Otherwise any member could test which email addresses have accounts.
    const { member, outsider, path } = await setup();
    const known = await t.as(member).post(path, { email: outsider.email });
    const unknown = await t.as(member).post(path, { email: 'nobody@example.com' });
    expectProblem(known, 403, 'FORBIDDEN');
    expect(unknown.body).toEqual(known.body);
  });

  it('validates the body', async () => {
    const { admin, outsider, path } = await setup();
    const { email } = outsider;
    for (const body of [{}, { email: 'nope' }, { email, role: 'owner' }, { email, extra: 1 }]) {
      expectProblem(await t.as(admin).post(path, body), 400, 'VALIDATION_ERROR');
    }
  });
});

describe('PATCH /teams/:teamId/members/:userId', () => {
  it('lets an admin promote and demote others', async () => {
    const { admin, member, team, path } = await setup();
    for (const role of ['admin', 'member']) {
      const res = await t.as(admin).patch(`${path}/${member.id}`, { role });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ userId: member.id, email: member.email, role });
      expect(await roleOf(team, member)).toBe(role);
    }
  });

  it('changes the role in this team only, for someone who is in two teams', async () => {
    // Anyone can create a team and add a registered user to it. If the update were not limited to
    // the team in the URL, that would be enough to make someone an admin of a team you do not run.
    const { admin, member, team, path } = await setup();
    const otherTeam = await createTeam(t.db, { members: [member] });
    const promoted = await t.as(admin).patch(`${path}/${member.id}`, { role: 'admin' });
    expect(promoted.status).toBe(200);
    expect(await roleOf(team, member)).toBe('admin');
    expect(await roleOf(otherTeam, member)).toBe('member');
  });

  it('forbids a plain member, including promoting themselves', async () => {
    const { admin, member, team, path } = await setup();
    const promoteSelf = await t.as(member).patch(`${path}/${member.id}`, { role: 'admin' });
    expectProblem(promoteSelf, 403, 'FORBIDDEN');
    const demoteAdmin = await t.as(member).patch(`${path}/${admin.id}`, { role: 'member' });
    expectProblem(demoteAdmin, 403, 'FORBIDDEN');
    expect(await roleOf(team, member)).toBe('member');
    expect(await roleOf(team, admin)).toBe('admin');
  });

  it('does not find users who are not in this team', async () => {
    const { admin, outsider, path } = await setup();
    // In another team, to show that the lookup is limited to the team in the URL.
    await createTeam(t.db, { members: [outsider] });
    for (const id of [outsider.id, randomUUID()]) {
      const res = await t.as(admin).patch(`${path}/${id}`, { role: 'admin' });
      expectProblem(res, 404, 'NOT_FOUND');
    }
  });

  it('refuses to demote the last admin, but not an admin who has a colleague', async () => {
    const { admin, member, team, path } = await setup();
    const demoteSelf = () => t.as(admin).patch(`${path}/${admin.id}`, { role: 'member' });

    expectProblem(await demoteSelf(), 409, 'LAST_ADMIN');
    expect(await roleOf(team, admin)).toBe('admin');
    // Setting the role they already have takes nothing away.
    expect((await t.as(admin).patch(`${path}/${admin.id}`, { role: 'admin' })).status).toBe(200);

    await t.as(admin).patch(`${path}/${member.id}`, { role: 'admin' });
    expect((await demoteSelf()).status).toBe(200);
  });

  it('validates the body and the user ID', async () => {
    const { admin, member, path } = await setup();
    for (const body of [{}, { role: 'owner' }, { role: 'admin', extra: 1 }]) {
      const res = await t.as(admin).patch(`${path}/${member.id}`, body);
      expectProblem(res, 400, 'VALIDATION_ERROR');
    }
    const res = await t.as(admin).patch(`${path}/not-a-uuid`, { role: 'admin' });
    expectProblem(res, 400, 'VALIDATION_ERROR');
  });
});

describe('DELETE /teams/:teamId/members/:userId', () => {
  it('lets an admin remove a member, who loses access at once', async () => {
    const { admin, member, team, path } = await setup();
    expect((await t.as(member).get(path)).status).toBe(200);
    expect((await t.as(admin).delete(`${path}/${member.id}`)).status).toBe(204);
    // The same login token as before: access depends on the membership, not on the session.
    expectProblem(await t.as(member).get(path), 404, 'NOT_FOUND');
    expectProblem(await t.as(member).get(`/teams/${team.id}`), 404, 'NOT_FOUND');
  });

  it('removes someone who is in two teams from this team only', async () => {
    const { admin, member, team, path } = await setup();
    const otherTeam = await createTeam(t.db, { members: [member] });
    expect((await t.as(admin).delete(`${path}/${member.id}`)).status).toBe(204);
    expect(await roleOf(team, member)).toBeUndefined();
    expect(await roleOf(otherTeam, member)).toBe('member');
  });

  it('lets a plain member leave, but not remove anyone else', async () => {
    const { admin, member, team, path } = await setup();
    expectProblem(await t.as(member).delete(`${path}/${admin.id}`), 403, 'FORBIDDEN');
    expect(await roleOf(team, admin)).toBe('admin');
    expect((await t.as(member).delete(`${path}/${member.id}`)).status).toBe(204);
    expect(await roleOf(team, member)).toBeUndefined();
  });

  it('refuses to let the last admin leave, but not an admin who has a colleague', async () => {
    const { admin, member, team, path } = await setup();
    const leave = () => t.as(admin).delete(`${path}/${admin.id}`);

    expectProblem(await leave(), 409, 'LAST_ADMIN');
    expect(await roleOf(team, admin)).toBe('admin');

    await t.as(admin).patch(`${path}/${member.id}`, { role: 'admin' });
    expect((await leave()).status).toBe(204);
  });

  it('does not find, or remove, users who are not in this team', async () => {
    const { admin, outsider, path } = await setup();
    const otherTeam = await createTeam(t.db, { members: [outsider] });
    expectProblem(await t.as(admin).delete(`${path}/${outsider.id}`), 404, 'NOT_FOUND');
    expect(await roleOf(otherTeam, outsider)).toBe('member');
  });

  it("keeps a leaver's notes, and gives access back when they rejoin", async () => {
    const { admin, member, team, path } = await setup();
    const note = await createNote(t.db, team, member, { visibility: 'private' });

    await t.as(member).delete(`${path}/${member.id}`);
    expect(await t.db.$count(notes, eq(notes.id, note.id))).toBe(1);
    expectProblem(await t.as(member).get(path), 404, 'NOT_FOUND');

    const rejoined = await t.as(admin).post(path, { email: member.email });
    expect(rejoined.status).toBe(201);
    expect((await t.as(member).get(path)).status).toBe(200);
    // The note still names them as author, which is what the notes module checks.
    const [stored] = await t.db.select().from(notes).where(eq(notes.id, note.id));
    expect(stored?.authorId).toBe(member.id);
  });

  it('makes an admin who leaves and is added back a plain member', async () => {
    // Rejoining is a fresh start: the old role must not come back by itself.
    const { member, team, path } = await setup();
    const leaver = await createUser(t.db);
    await t.db.insert(memberships).values({ teamId: team.id, userId: leaver.id, role: 'admin' });
    await t.db.update(memberships).set({ role: 'admin' }).where(eq(memberships.userId, member.id));

    await t.as(leaver).delete(`${path}/${leaver.id}`);
    await t.as(member).post(path, { email: leaver.email });
    expect(await roleOf(team, leaver)).toBe('member');
  });
});

describe('requests that arrive at the same moment', () => {
  /**
   * Forces a race instead of hoping for one. The test holds the team's row lock while it sends the
   * requests, waits until all of them are blocked on it, and then lets go. By then each request has
   * passed the membership check, so each has seen the state from before the others.
   *
   * If the service stopped locking the team, the requests would never block and this would fail.
   */
  async function race(team: { id: string }, send: (() => PromiseLike<Response>)[]) {
    let responses: Promise<Response[]> | undefined;
    await t.db.transaction(async (tx) => {
      await tx.select().from(teams).where(eq(teams.id, team.id)).for('update');
      // `await` inside an async function is what makes supertest actually send a request.
      responses = Promise.all(send.map(async (start) => await start()));
      await expect
        .poll(async () => {
          // On another connection: Postgres shows a transaction the same activity list each time.
          const result = await t.db.execute<{ blocked: number }>(sql`
            select count(*)::int as blocked from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`);
          return result.rows[0]?.blocked;
        })
        .toBe(send.length);
    });
    return (await responses) ?? [];
  }

  const statuses = (responses: Response[]) => responses.map((res) => res.status).sort();

  /** Two admins and nobody else, so either may go but not both. */
  async function twoAdmins() {
    const a = await createUser(t.db);
    const b = await createUser(t.db);
    const team = await createTeam(t.db, { admins: [a, b] });
    const countAdmins = () =>
      t.db.$count(memberships, and(eq(memberships.teamId, team.id), eq(memberships.role, 'admin')));
    return { a, b, team, path: `/teams/${team.id}/members`, countAdmins };
  }

  it('lets only one of the last two admins leave', async () => {
    const { a, b, team, path, countAdmins } = await twoAdmins();
    const responses = await race(team, [
      () => t.as(a).delete(`${path}/${a.id}`),
      () => t.as(b).delete(`${path}/${b.id}`),
    ]);
    expect(statuses(responses)).toEqual([204, 409]);
    for (const res of responses) if (res.status === 409) expectProblem(res, 409, 'LAST_ADMIN');
    expect(await countAdmins()).toBe(1);
  });

  it('lets only one of the last two admins step down', async () => {
    const { a, b, team, path, countAdmins } = await twoAdmins();
    const responses = await race(team, [
      () => t.as(a).patch(`${path}/${a.id}`, { role: 'member' }),
      () => t.as(b).delete(`${path}/${b.id}`),
    ]);
    expect(responses.filter((res) => res.status === 409)).toHaveLength(1);
    expect(await countAdmins()).toBe(1);
  });

  it('re-checks the role, so an admin demoted a moment ago cannot demote back', async () => {
    const { a, b, team, path, countAdmins } = await twoAdmins();
    const responses = await race(team, [
      () => t.as(a).patch(`${path}/${b.id}`, { role: 'member' }),
      () => t.as(b).patch(`${path}/${a.id}`, { role: 'member' }),
    ]);
    // 403, not 409: the second caller is no longer an admin.
    expect(statuses(responses)).toEqual([200, 403]);
    expect(await countAdmins()).toBe(1);
  });

  it('adds a person once when two requests add them', async () => {
    const { a, b, team, path } = await twoAdmins();
    const { email } = await createUser(t.db);
    const responses = await race(team, [
      () => t.as(a).post(path, { email }),
      () => t.as(b).post(path, { email }),
    ]);
    expect(statuses(responses)).toEqual([201, 409]);
  });

  it('answers 404 when the team is deleted while a change is waiting', async () => {
    const { a, b, team } = await twoAdmins();
    const remove = (user: { token: string }) => () => t.as(user).delete(`/teams/${team.id}`);
    const responses = await race(team, [remove(a), remove(b)]);
    expect(statuses(responses)).toEqual([204, 404]);
  });
});

describe('access to members', () => {
  /** One valid request per endpoint, so that only the caller decides the answer. */
  const requestsBy = (client: TestApp['anonymous'], path: string, email: string, id: string) => [
    client.get(path),
    client.post(path, { email }),
    client.patch(`${path}/${id}`, { role: 'admin' }),
    client.delete(`${path}/${id}`),
  ];

  it('needs a login', async () => {
    const { member, outsider, path } = await setup();
    for (const req of requestsBy(t.anonymous, path, outsider.email, member.id)) {
      expectProblem(await req, 401, 'UNAUTHENTICATED');
    }
  });

  it('answers outsiders 404, even an admin of another team', async () => {
    const { member, outsider, team, path } = await setup();
    await createTeam(t.db, { admins: [outsider] });
    for (const req of requestsBy(t.as(outsider), path, outsider.email, member.id)) {
      expectProblem(await req, 404, 'NOT_FOUND');
    }
    expect(await roleOf(team, member)).toBe('member');
    expect(await roleOf(team, outsider)).toBeUndefined();
  });
});
