/**
 * The access matrix: every kind of caller against every team route, with the exact status each one
 * must get (ADR 0009).
 *
 * The expectations are written out by hand from the specification. They deliberately do not call
 * src/authz/policy.ts, because a wrong rule there would then make its own test pass. The last test
 * fails if a team route is mounted without being listed here.
 */
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { memberships, notes, noteVersions, teams } from '../../src/db/schema.js';
import type { ProblemCode } from '../../src/http/problem.js';
import { createTestApp, type ApiClient, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
import { createNote, createTeam, createUser, type TestUser } from '../helpers/factories.js';
import { listApiRoutes } from '../helpers/routes.js';

/** Callers who are not in the team. `otherTeamAdmin` has full rights, but in a different team. */
const NON_MEMBERS = ['anonymous', 'outsider', 'otherTeamAdmin'] as const;
/** Callers in the team. `author` is a plain member who wrote the notes; `admin` wrote none. */
const TEAM_CALLERS = ['member', 'author', 'admin'] as const;
type Caller = (typeof NON_MEMBERS)[number] | (typeof TEAM_CALLERS)[number];

/** A fresh team for one test, since many of the requests change or delete it. */
interface World {
  teamId: string;
  /** The caller's own ID, for "leave the team". A random one for the anonymous caller. */
  callerId: string;
  /** A member of the team who is none of the callers. */
  targetId: string;
  /** A registered user in no team, who can be added. */
  newcomerEmail: string;
  privateNoteId: string;
  teamNoteId: string;
  /** A team note at version 2, whose version 1 was private. */
  sharedNoteId: string;
}

interface MatrixRow {
  /** Method and path relative to /api/v1, spelled as in the OpenAPI document. */
  route: string;
  /** Tells rows for the same route apart. */
  what: string;
  /** Expected status for each caller in the team. Non-members are the same in every row. */
  expected: Record<(typeof TEAM_CALLERS)[number], number>;
  send: (client: ApiClient, world: World) => Test;
}

const MATRIX: MatrixRow[] = [
  {
    route: 'GET /teams/{teamId}',
    what: 'view the team',
    expected: { member: 200, author: 200, admin: 200 },
    send: (client, w) => client.get(`/teams/${w.teamId}`),
  },
  {
    route: 'PATCH /teams/{teamId}',
    what: 'rename the team',
    expected: { member: 403, author: 403, admin: 200 },
    send: (client, w) => client.patch(`/teams/${w.teamId}`, { name: 'Renamed' }),
  },
  {
    route: 'DELETE /teams/{teamId}',
    what: 'delete the team',
    expected: { member: 403, author: 403, admin: 204 },
    send: (client, w) => client.delete(`/teams/${w.teamId}`),
  },
  {
    route: 'GET /teams/{teamId}/members',
    what: 'list members',
    expected: { member: 200, author: 200, admin: 200 },
    send: (client, w) => client.get(`/teams/${w.teamId}/members`),
  },
  {
    route: 'POST /teams/{teamId}/members',
    what: 'add a member',
    expected: { member: 403, author: 403, admin: 201 },
    send: (client, w) => client.post(`/teams/${w.teamId}/members`, { email: w.newcomerEmail }),
  },
  {
    route: 'PATCH /teams/{teamId}/members/{userId}',
    what: "change someone's role",
    expected: { member: 403, author: 403, admin: 200 },
    send: (client, w) =>
      client.patch(`/teams/${w.teamId}/members/${w.targetId}`, { role: 'admin' }),
  },
  {
    route: 'PATCH /teams/{teamId}/members/{userId}',
    what: 'make yourself an admin',
    // The admin already is one, so for them this changes nothing.
    expected: { member: 403, author: 403, admin: 200 },
    send: (client, w) =>
      client.patch(`/teams/${w.teamId}/members/${w.callerId}`, { role: 'admin' }),
  },
  {
    route: 'DELETE /teams/{teamId}/members/{userId}',
    what: 'remove someone else',
    expected: { member: 403, author: 403, admin: 204 },
    send: (client, w) => client.delete(`/teams/${w.teamId}/members/${w.targetId}`),
  },
  {
    route: 'DELETE /teams/{teamId}/members/{userId}',
    what: 'leave the team',
    // Anyone may leave except the only admin, who would strand the team.
    expected: { member: 204, author: 204, admin: 409 },
    send: (client, w) => client.delete(`/teams/${w.teamId}/members/${w.callerId}`),
  },
  {
    route: 'GET /teams/{teamId}/notes',
    what: 'list notes',
    expected: { member: 200, author: 200, admin: 200 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes`),
  },
  {
    route: 'POST /teams/{teamId}/notes',
    what: 'write a note',
    expected: { member: 201, author: 201, admin: 201 },
    send: (client, w) => client.post(`/teams/${w.teamId}/notes`, { title: 'New' }),
  },
  {
    route: 'GET /teams/{teamId}/notes/{noteId}',
    what: 'read a private note',
    // Private means private from admins too, and the answer must not reveal that the note exists.
    expected: { member: 404, author: 200, admin: 404 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes/${w.privateNoteId}`),
  },
  {
    route: 'GET /teams/{teamId}/notes/{noteId}',
    what: 'read a team note',
    expected: { member: 200, author: 200, admin: 200 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes/${w.teamNoteId}`),
  },
  {
    route: 'PATCH /teams/{teamId}/notes/{noteId}',
    what: 'edit a private note',
    expected: { member: 404, author: 200, admin: 404 },
    send: (client, w) =>
      client
        .patch(`/teams/${w.teamId}/notes/${w.privateNoteId}`, { title: 'Edited' })
        .set('If-Match', '"1"'),
  },
  {
    route: 'PATCH /teams/{teamId}/notes/{noteId}',
    what: 'edit a team note',
    expected: { member: 403, author: 200, admin: 200 },
    send: (client, w) =>
      client
        .patch(`/teams/${w.teamId}/notes/${w.teamNoteId}`, { title: 'Edited' })
        .set('If-Match', '"1"'),
  },
  {
    route: 'PATCH /teams/{teamId}/notes/{noteId}',
    what: 'share a private note',
    expected: { member: 404, author: 200, admin: 404 },
    send: (client, w) =>
      client
        .patch(`/teams/${w.teamId}/notes/${w.privateNoteId}`, { visibility: 'team' })
        .set('If-Match', '"1"'),
  },
  {
    route: 'PATCH /teams/{teamId}/notes/{noteId}',
    what: 'stop sharing a team note',
    // Only the author decides who may read a note, so an admin is refused as well.
    expected: { member: 403, author: 200, admin: 403 },
    send: (client, w) =>
      client
        .patch(`/teams/${w.teamId}/notes/${w.teamNoteId}`, { visibility: 'private' })
        .set('If-Match', '"1"'),
  },
  {
    route: 'DELETE /teams/{teamId}/notes/{noteId}',
    what: 'delete a private note',
    expected: { member: 404, author: 204, admin: 404 },
    send: (client, w) => client.delete(`/teams/${w.teamId}/notes/${w.privateNoteId}`),
  },
  {
    route: 'DELETE /teams/{teamId}/notes/{noteId}',
    what: 'delete a team note',
    expected: { member: 403, author: 204, admin: 204 },
    send: (client, w) => client.delete(`/teams/${w.teamId}/notes/${w.teamNoteId}`),
  },
  {
    route: 'GET /teams/{teamId}/notes/{noteId}/versions',
    what: 'list the versions of a private note',
    expected: { member: 404, author: 200, admin: 404 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes/${w.privateNoteId}/versions`),
  },
  {
    route: 'GET /teams/{teamId}/notes/{noteId}/versions',
    what: 'list the versions of a team note',
    expected: { member: 200, author: 200, admin: 200 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes/${w.teamNoteId}/versions`),
  },
  {
    route: 'GET /teams/{teamId}/notes/{noteId}/versions/{version}',
    what: 'read a version of a private note',
    expected: { member: 404, author: 200, admin: 404 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes/${w.privateNoteId}/versions/1`),
  },
  {
    route: 'GET /teams/{teamId}/notes/{noteId}/versions/{version}',
    what: 'read a version of a team note',
    expected: { member: 200, author: 200, admin: 200 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes/${w.teamNoteId}/versions/1`),
  },
  {
    route: 'GET /teams/{teamId}/notes/{noteId}/versions/{version}',
    what: 'read a version from before the note was shared',
    // Sharing a note must not expose the drafts before it (ADR 0013).
    expected: { member: 404, author: 200, admin: 404 },
    send: (client, w) => client.get(`/teams/${w.teamId}/notes/${w.sharedNoteId}/versions/1`),
  },
  {
    route: 'POST /teams/{teamId}/notes/{noteId}/versions/{version}/restore',
    what: 'restore a version of a private note',
    expected: { member: 404, author: 200, admin: 404 },
    send: (client, w) =>
      client
        .post(`/teams/${w.teamId}/notes/${w.privateNoteId}/versions/1/restore`)
        .set('If-Match', '"1"'),
  },
  {
    route: 'POST /teams/{teamId}/notes/{noteId}/versions/{version}/restore',
    what: 'restore a version of a team note',
    expected: { member: 403, author: 200, admin: 200 },
    send: (client, w) =>
      client
        .post(`/teams/${w.teamId}/notes/${w.teamNoteId}/versions/1/restore`)
        .set('If-Match', '"1"'),
  },
  {
    route: 'POST /teams/{teamId}/notes/{noteId}/versions/{version}/restore',
    what: 'restore a version from before the note was shared',
    // A member may not restore anything, and is told so before the version is looked up.
    expected: { member: 403, author: 200, admin: 404 },
    send: (client, w) =>
      client
        .post(`/teams/${w.teamId}/notes/${w.sharedNoteId}/versions/1/restore`)
        .set('If-Match', '"2"'),
  },
  {
    route: 'GET /teams/{teamId}/audit-events',
    what: 'read the audit log',
    expected: { member: 403, author: 403, admin: 200 },
    send: (client, w) => client.get(`/teams/${w.teamId}/audit-events`),
  },
];

/** The only error code each refused request in the matrix may carry. */
const CODE_BY_STATUS: Record<number, ProblemCode> = {
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'LAST_ADMIN',
};

let t: TestApp;
let users: Record<Exclude<Caller, 'anonymous'>, TestUser>;
let target: TestUser;
let newcomer: TestUser;

beforeAll(async () => {
  t = await createTestApp();
  users = {
    outsider: await createUser(t.db),
    otherTeamAdmin: await createUser(t.db),
    member: await createUser(t.db),
    author: await createUser(t.db),
    admin: await createUser(t.db),
  };
  target = await createUser(t.db);
  newcomer = await createUser(t.db);
  await createTeam(t.db, { name: 'Team B', admins: [users.otherTeamAdmin] });
});

afterAll(() => t.close());

/** Creates the team and its three notes, all written by `author`. */
async function createWorld(caller: Caller): Promise<World> {
  const team = await createTeam(t.db, {
    name: 'Team A',
    admins: [users.admin],
    members: [users.member, users.author, target],
  });
  const privateNote = await createNote(t.db, team, users.author, { visibility: 'private' });
  const teamNote = await createNote(t.db, team, users.author, { visibility: 'team' });
  const sharedNote = await createNote(t.db, team, users.author, { visibility: 'team', version: 2 });
  await t.db.insert(noteVersions).values({
    noteId: sharedNote.id,
    version: 1,
    title: 'Draft',
    body: 'Not shared yet',
    visibility: 'private',
    createdBy: users.author.id,
    createdAt: sharedNote.createdAt,
  });
  return {
    teamId: team.id,
    callerId: caller === 'anonymous' ? randomUUID() : users[caller].id,
    targetId: target.id,
    newcomerEmail: newcomer.email,
    privateNoteId: privateNote.id,
    teamNoteId: teamNote.id,
    sharedNoteId: sharedNote.id,
  };
}

const clientFor = (caller: Caller): ApiClient =>
  caller === 'anonymous' ? t.anonymous : t.as(users[caller]);

/** Everything stored about one team, to prove that a refused request changed nothing. */
async function readTeamData(teamId: string) {
  return {
    team: await t.db.select().from(teams).where(eq(teams.id, teamId)),
    members: await t.db
      .select()
      .from(memberships)
      .where(eq(memberships.teamId, teamId))
      .orderBy(asc(memberships.userId)),
    notes: await t.db.select().from(notes).where(eq(notes.teamId, teamId)).orderBy(asc(notes.id)),
    versions: await t.db
      .select({ version: noteVersions })
      .from(noteVersions)
      .innerJoin(notes, eq(notes.id, noteVersions.noteId))
      .where(eq(notes.teamId, teamId))
      .orderBy(asc(noteVersions.noteId), asc(noteVersions.version)),
  };
}

describe.each(MATRIX)('$route: $what', ({ expected, send }) => {
  const statuses: [Caller, number][] = [
    ['anonymous', 401],
    ['outsider', 404],
    ['otherTeamAdmin', 404],
    ...TEAM_CALLERS.map((caller): [Caller, number] => [caller, expected[caller]]),
  ];

  it.each(statuses)('%s gets %i', async (caller, status) => {
    const world = await createWorld(caller);
    const before = await readTeamData(world.teamId);
    const res = await send(clientFor(caller), world);

    if (status < 400) {
      expect({ status: res.status, body: res.body }).toMatchObject({ status });
      return;
    }
    const code = CODE_BY_STATUS[status];
    if (code === undefined) throw new Error(`No error code is listed for status ${String(status)}`);
    expectProblem(res, status, code);
    expect(await readTeamData(world.teamId)).toEqual(before);

    // To a non-member, a real team must be indistinguishable from one that does not exist.
    if ((NON_MEMBERS as readonly Caller[]).includes(caller)) {
      const missing = await send(clientFor(caller), { ...world, teamId: randomUUID() });
      expect({ status: missing.status, body: missing.body }).toEqual({
        status: res.status,
        body: res.body,
      });
    }
  });
});

describe('coverage of the matrix', () => {
  it('includes every mounted team route, and no route that does not exist', () => {
    const mounted = listApiRoutes(t.deps)
      .filter(({ path }) => path.includes('{teamId}'))
      .map(({ method, path }) => `${method.toUpperCase()} ${path.replace('/api/v1', '')}`);
    const covered = new Set(MATRIX.map(({ route }) => route));
    expect([...covered].sort()).toEqual(mounted.sort());
  });
});
