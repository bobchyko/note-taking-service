/**
 * Ways information could escape a team, or a private note, other than by asking for it directly:
 * mixed-up IDs, lists, search, cursors, differences between errors, and access that outlives a
 * membership (ADR 0009). The plain "who may do what" cases are in isolation-matrix.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Response } from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { memberships, notes } from '../../src/db/schema.js';
import { decodeCursor, encodeCursor } from '../../src/http/cursor.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
import {
  createNote,
  createTeam,
  createUser,
  type TestNote,
  type TestTeam,
  type TestUser,
} from '../helpers/factories.js';

let t: TestApp;
let admin: TestUser;
let author: TestUser;
let member: TestUser;
/** Member of Team A and admin of Team B: the caller for whom mixing up two teams could work. */
let both: TestUser;
let outsider: TestUser;
let teamA: TestTeam;
let teamB: TestTeam;

beforeAll(async () => {
  t = await createTestApp();
  admin = await createUser(t.db);
  author = await createUser(t.db, { displayName: 'The Author' });
  member = await createUser(t.db);
  both = await createUser(t.db);
  outsider = await createUser(t.db);
});

afterAll(() => t.close());

// Fresh teams for each test, so that the lists contain exactly what the test put there.
beforeEach(async () => {
  teamA = await createTeam(t.db, {
    name: 'Team A',
    admins: [admin],
    members: [author, member, both],
  });
  teamB = await createTeam(t.db, { name: 'Team B', admins: [both], members: [author] });
});

/** The parts of a response a caller could compare to tell two situations apart. */
const visibleParts = (res: Response) => ({
  status: res.status,
  body: res.body,
  etag: res.headers.etag,
  contentType: res.headers['content-type'],
});

const titles = (res: Response): string[] => {
  expect({ status: res.status, body: res.body }).toMatchObject({ status: 200 });
  return (res.body.items as { title: string }[]).map((item) => item.title);
};

const readNote = async (id: string): Promise<TestNote | undefined> =>
  (await t.db.select().from(notes).where(eq(notes.id, id)))[0];

describe('IDs from another team', () => {
  it("does not reach a Team B note through Team A's URL, even for its author", async () => {
    // The caller belongs to both teams, wrote the note and is admin of Team B, so only the
    // team_id condition in the query can stop this.
    const note = await createNote(t.db, teamB, both, { visibility: 'team' });
    const url = (id: string) => `/teams/${teamA.id}/notes/${id}`;
    const client = t.as(both);

    for (const send of [
      (id: string) => client.get(url(id)),
      (id: string) => client.patch(url(id), { title: 'Moved' }).set('If-Match', '"1"'),
      (id: string) => client.delete(url(id)),
    ]) {
      const res = await send(note.id);
      expectProblem(res, 404, 'NOT_FOUND');
      expect(visibleParts(res)).toEqual(visibleParts(await send(randomUUID())));
    }
    expect(await readNote(note.id)).toEqual(note);
    // The same note does open under its own team, so the 404s above come from the wrong team ID.
    expect((await client.get(`/teams/${teamB.id}/notes/${note.id}`)).status).toBe(200);
  });

  it("does not change a Team B membership through Team A's URL", async () => {
    // Team A's admin knows the ID of someone who is only in Team B.
    const stranger = await createUser(t.db);
    await t.db
      .insert(memberships)
      .values({ teamId: teamB.id, userId: stranger.id, role: 'member' });
    const url = (id: string) => `/teams/${teamA.id}/members/${id}`;
    const client = t.as(admin);

    for (const send of [
      (id: string) => client.patch(url(id), { role: 'admin' }),
      (id: string) => client.delete(url(id)),
    ]) {
      const res = await send(stranger.id);
      expectProblem(res, 404, 'NOT_FOUND');
      expect(visibleParts(res)).toEqual(visibleParts(await send(randomUUID())));
    }
    const rows = await t.db.select().from(memberships).where(eq(memberships.userId, stranger.id));
    expect(rows).toMatchObject([{ teamId: teamB.id, role: 'member' }]);
  });

  it('refuses a team or author ID in the body, so a note cannot be moved or forged', async () => {
    const note = await createNote(t.db, teamA, author, { visibility: 'team' });
    for (const extra of [{ teamId: teamB.id }, { authorId: member.id }]) {
      const created = await t
        .as(author)
        .post(`/teams/${teamA.id}/notes`, { title: 'New', ...extra });
      expectProblem(created, 400, 'VALIDATION_ERROR');
      const edited = await t
        .as(author)
        .patch(`/teams/${teamA.id}/notes/${note.id}`, { title: 'New', ...extra })
        .set('If-Match', '"1"');
      expectProblem(edited, 400, 'VALIDATION_ERROR');
    }
    expect(await readNote(note.id)).toEqual(note);
  });
});

describe('lists and search', () => {
  beforeEach(async () => {
    await createNote(t.db, teamA, author, { title: 'A shared', body: 'zebra', visibility: 'team' });
    await createNote(t.db, teamA, author, { title: 'A private', body: 'zebra' });
    await createNote(t.db, teamA, admin, { title: 'A admin private', body: 'zebra' });
    await createNote(t.db, teamB, author, { title: 'B shared', body: 'zebra', visibility: 'team' });
    await createNote(t.db, teamB, author, { title: 'B private', body: 'zebra' });
  });

  it.each([
    ['no filter', ''],
    ['search that matches every note', '?q=zebra'],
    ["filter on the author's ID", '?authorId=AUTHOR'],
  ])('shows each caller only what they may see: %s', async (_name, query) => {
    const list = async (user: TestUser, team: TestTeam) =>
      titles(
        await t.as(user).get(`/teams/${team.id}/notes${query.replace('AUTHOR', author.id)}`),
      ).sort();
    const byAuthorOnly = query.includes('AUTHOR');

    expect(await list(member, teamA)).toEqual(['A shared']);
    expect(await list(author, teamA)).toEqual(['A private', 'A shared']);
    // Admins see their own private notes, not other people's.
    expect(await list(admin, teamA)).toEqual(
      byAuthorOnly ? ['A shared'] : ['A admin private', 'A shared'],
    );
    expect(await list(author, teamB)).toEqual(['B private', 'B shared']);
    expect(await list(both, teamB)).toEqual(['B shared']);
  });

  it("returns only the caller's own notes when asked for private ones", async () => {
    const url = `/teams/${teamA.id}/notes?visibility=private`;
    expect(titles(await t.as(member).get(url))).toEqual([]);
    expect(titles(await t.as(author).get(url))).toEqual(['A private']);
    expect(titles(await t.as(admin).get(url))).toEqual(['A admin private']);
    expect(titles(await t.as(admin).get(`${url}&authorId=${author.id}`))).toEqual([]);
  });

  it('answers a search for hidden text exactly like a search for text that is nowhere', async () => {
    const search = (q: string) => t.as(admin).get(`/teams/${teamA.id}/notes?q=${q}`);
    const hidden = await search('A%20private');
    expect(titles(hidden)).toEqual([]);
    expect(hidden.body).toEqual((await search('found-nowhere')).body);
  });

  it('does not let special characters in a search get around the filters', async () => {
    // `%` would match every note as a LIKE pattern, and the quote would end an SQL string.
    for (const q of ['%', '_', "' OR 1=1 --", "') OR ('1'='1"]) {
      const res = await t.as(member).get(`/teams/${teamA.id}/notes?q=${encodeURIComponent(q)}`);
      expect(titles(res)).toEqual([]);
    }
  });

  it("lists only the caller's own teams", async () => {
    const ids = async (user: TestUser) => {
      const res = await t.as(user).get('/teams');
      expect(res.status).toBe(200);
      return (res.body.items as { id: string }[]).map((team) => team.id);
    };
    expect(await ids(outsider)).toEqual([]);
    expect(await ids(member)).not.toContain(teamB.id);
    expect(await ids(both)).toEqual(expect.arrayContaining([teamA.id, teamB.id]));
    expectProblem(await t.anonymous.get('/teams'), 401, 'UNAUTHENTICATED');
  });

  it('never includes a password hash or a session token', async () => {
    for (const path of ['', '/members', '/notes']) {
      const res = await t.as(member).get(`/teams/${teamA.id}${path}`);
      expect(res.status).toBe(200);
      expect(res.text).not.toMatch(/password|token/i);
    }
  });
});

describe('cursors', () => {
  const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));

  it('pages past hidden notes without returning, counting or pointing at them', async () => {
    // Newest first: hidden, shared 3, hidden, shared 2, hidden, shared 1, hidden.
    for (let i = 0; i < 7; i += 1) {
      const shared = i % 2 === 1;
      await createNote(t.db, teamA, author, {
        title: shared ? `Shared ${String((i + 1) / 2)}` : `Hidden ${String(i)}`,
        visibility: shared ? 'team' : 'private',
        createdAt: at(i),
      });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      const res = await t.as(member).get(`/teams/${teamA.id}/notes?limit=1${query}`);
      // Full pages: an empty or short one would show where hidden notes are.
      expect(titles(res)).toHaveLength(1);
      seen.push(...titles(res));
      cursor = res.body.nextCursor as string | null;
      // A cursor holds a note's ID and time, so it must be made from the item just returned.
      if (cursor !== null) expect(decodeCursor(cursor).id).toBe(res.body.items[0].id);
    } while (cursor !== null && seen.length < 10);
    // The loop ends at "Shared 1": a further page would reveal the hidden note behind it.
    expect(seen).toEqual(['Shared 3', 'Shared 2', 'Shared 1']);
  });

  it('applies the team and visibility rules to a cursor from another team or a forged one', async () => {
    await createNote(t.db, teamA, author, {
      title: 'Shared',
      visibility: 'team',
      createdAt: at(1),
    });
    const hidden = await createNote(t.db, teamA, author, { title: 'Hidden', createdAt: at(2) });
    await createNote(t.db, teamB, author, { title: 'B old', visibility: 'team', createdAt: at(1) });
    for (const second of [3, 4]) {
      await createNote(t.db, teamB, author, { visibility: 'team', createdAt: at(second) });
    }

    const pageB = await t.as(both).get(`/teams/${teamB.id}/notes?limit=1`);
    const fromTeamB = pageB.body.nextCursor as string;
    expect(fromTeamB).toEqual(expect.any(String));
    // Starts just before the hidden note, so a query without the visibility rule would return it.
    const forged = encodeCursor({ createdAt: at(3), id: hidden.id });

    for (const [user, cursor] of [
      [both, fromTeamB],
      [member, forged],
    ] as const) {
      const res = await t.as(user).get(`/teams/${teamA.id}/notes?cursor=${cursor}`);
      expect(titles(res)).toEqual(['Shared']);
    }
    // A cursor is a position, not a permission.
    expectProblem(
      await t.as(outsider).get(`/teams/${teamA.id}/notes?cursor=${forged}`),
      404,
      'NOT_FOUND',
    );
  });
});

describe('differences between errors', () => {
  it('answers alike for a hidden note and a missing one, whatever If-Match says', async () => {
    const hidden = await createNote(t.db, teamA, author);
    // Admin is the interesting caller: the role allows edits, so only visibility stops them.
    for (const user of [admin, member]) {
      for (const ifMatch of [undefined, '"1"', '"99"', 'nonsense']) {
        for (const body of [{ title: 'x' }, { visibility: 'team' }]) {
          const send = (id: string) => {
            const test = t.as(user).patch(`/teams/${teamA.id}/notes/${id}`, body);
            return ifMatch === undefined ? test : test.set('If-Match', ifMatch);
          };
          const res = await send(hidden.id);
          expectProblem(res, 404, 'NOT_FOUND');
          expect(visibleParts(res)).toEqual(visibleParts(await send(randomUUID())));
        }
      }
      for (const method of ['get', 'delete'] as const) {
        const send = (id: string) => t.as(user)[method](`/teams/${teamA.id}/notes/${id}`);
        const res = await send(hidden.id);
        expectProblem(res, 404, 'NOT_FOUND');
        expect(visibleParts(res)).toEqual(visibleParts(await send(randomUUID())));
      }
    }
    expect(await readNote(hidden.id)).toEqual(hidden);
  });

  it('reports a missing permission before a missing or stale If-Match', async () => {
    const note = await createNote(t.db, teamA, author, { visibility: 'team' });
    const url = `/teams/${teamA.id}/notes/${note.id}`;
    expectProblem(await t.as(member).patch(url, { title: 'x' }), 403, 'FORBIDDEN');
    expectProblem(
      await t.as(member).patch(url, { title: 'x' }).set('If-Match', '"99"'),
      403,
      'FORBIDDEN',
    );
    // Someone who may edit is told about the header.
    expectProblem(await t.as(admin).patch(url, { title: 'x' }), 428, 'PRECONDITION_REQUIRED');
    expectProblem(
      await t.as(admin).patch(url, { title: 'x' }).set('If-Match', '"99"'),
      412,
      'PRECONDITION_FAILED',
    );
  });

  it('does not validate the body or query for an outsider, which would confirm the team', async () => {
    const client = t.as(outsider);
    const base = `/teams/${teamA.id}`;
    for (const res of [
      await client.patch(base, { wrong: true }),
      await client.post(`${base}/members`, { wrong: true }),
      await client.patch(`${base}/members/${member.id}`, { wrong: true }),
      await client.post(`${base}/notes`, { wrong: true }),
      await client.patch(`${base}/notes/${randomUUID()}`, { wrong: true }),
      await client.get(`${base}/notes?limit=0&cursor=wrong`),
    ]) {
      expectProblem(res, 404, 'NOT_FOUND');
    }
  });

  it('does not tell a plain member whether an email address is registered', async () => {
    // Only admins may learn this, as the accepted cost of adding people by email.
    for (const email of [outsider.email, `${randomUUID()}@example.com`]) {
      const res = await t.as(member).post(`/teams/${teamA.id}/members`, { email });
      expectProblem(res, 403, 'FORBIDDEN');
    }
  });
});

describe('changes to a membership', () => {
  it('ends access at once, keeps the notes, and restores private ones on rejoining', async () => {
    const privateNote = await createNote(t.db, teamA, author, { title: 'Mine' });
    const teamNote = await createNote(t.db, teamA, author, { title: 'Ours', visibility: 'team' });
    const base = `/teams/${teamA.id}`;
    // The same token throughout: removal must not depend on the session ending.
    const client = t.as(author);
    expect((await client.get(`${base}/notes/${privateNote.id}`)).status).toBe(200);

    expect((await t.as(admin).delete(`${base}/members/${author.id}`)).status).toBe(204);

    for (const res of [
      await client.get(base),
      await client.get(`${base}/members`),
      await client.get(`${base}/notes`),
      await client.post(`${base}/notes`, { title: 'Back door' }),
      await client.get(`${base}/notes/${privateNote.id}`),
      await client.get(`${base}/notes/${teamNote.id}`),
      await client.patch(`${base}/notes/${teamNote.id}`, { title: 'x' }).set('If-Match', '"1"'),
      await client.delete(`${base}/notes/${teamNote.id}`),
      // Removing yourself again must not say that you once belonged.
      await client.delete(`${base}/members/${author.id}`),
    ]) {
      expectProblem(res, 404, 'NOT_FOUND');
    }
    // Other teams are not affected.
    expect((await client.get(`/teams/${teamB.id}`)).status).toBe(200);

    // The team keeps the shared note, still under its author's name. The private one stays hidden.
    const left = await t.as(admin).get(`${base}/notes`);
    expect(left.body.items).toMatchObject([
      { id: teamNote.id, author: { id: author.id, displayName: 'The Author' } },
    ]);
    expectProblem(await t.as(admin).get(`${base}/notes/${privateNote.id}`), 404, 'NOT_FOUND');

    const added = await t.as(admin).post(`${base}/members`, { email: author.email });
    expect(added.status).toBe(201);
    expect(titles(await client.get(`${base}/notes`)).sort()).toEqual(['Mine', 'Ours']);
    const returned = await client.get(`${base}/notes/${privateNote.id}`);
    expect(returned.body).toMatchObject({ title: 'Mine', visibility: 'private', version: 1 });
  });

  it('takes admin rights away on the next request after a demotion', async () => {
    await t.db.insert(memberships).values({ teamId: teamA.id, userId: outsider.id, role: 'admin' });
    const note = await createNote(t.db, teamA, author, { visibility: 'team' });
    const base = `/teams/${teamA.id}`;
    const demoted = await t.as(admin).patch(`${base}/members/${outsider.id}`, { role: 'member' });
    expect(demoted.status).toBe(200);

    const client = t.as(outsider);
    expectProblem(await client.patch(base, { name: 'x' }), 403, 'FORBIDDEN');
    expectProblem(
      await client.patch(`${base}/members/${outsider.id}`, { role: 'admin' }),
      403,
      'FORBIDDEN',
    );
    expectProblem(await client.delete(`${base}/notes/${note.id}`), 403, 'FORBIDDEN');
  });

  it('hides a note from everyone else as soon as its author stops sharing it', async () => {
    const note = await createNote(t.db, teamA, author, { title: 'Oops', visibility: 'team' });
    const url = `/teams/${teamA.id}/notes/${note.id}`;
    expect((await t.as(admin).get(url)).status).toBe(200);
    const res = await t.as(author).patch(url, { visibility: 'private' }).set('If-Match', '"1"');
    expect(res.status).toBe(200);

    for (const user of [admin, member]) {
      expectProblem(await t.as(user).get(url), 404, 'NOT_FOUND');
      expect(titles(await t.as(user).get(`/teams/${teamA.id}/notes?q=Oops`))).toEqual([]);
      // Knowing the current ETag from before does not help.
      expectProblem(
        await t.as(user).patch(url, { title: 'x' }).set('If-Match', '"2"'),
        404,
        'NOT_FOUND',
      );
    }
  });
});
