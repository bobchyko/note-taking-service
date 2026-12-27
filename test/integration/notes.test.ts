/**
 * Creating, reading, editing, sharing and deleting single notes, and what happens when requests
 * race. Lists and search are in notes-list.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Transaction } from '../../src/db/client.js';
import { auditEvents, memberships, notes, teams } from '../../src/db/schema.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
import {
  addMember,
  createNote,
  createTeam,
  createUser,
  type TestNote,
  type TestTeam,
  type TestUser,
} from '../helpers/factories.js';

let t: TestApp;
let author: TestUser;
let member: TestUser;
let admin: TestUser;
let outsider: TestUser;
let team: TestTeam;

beforeAll(async () => {
  t = await createTestApp();
  author = await createUser(t.db, { displayName: 'Author' });
  member = await createUser(t.db);
  admin = await createUser(t.db);
  outsider = await createUser(t.db);
  team = await createTeam(t.db, { admins: [admin], members: [author, member] });
});

afterAll(() => t.close());

const notesPath = () => `/teams/${team.id}/notes`;
const notePath = (note: { id: string }) => `${notesPath()}/${note.id}`;

/** Sends an edit based on the given version. */
const edit = (user: TestUser, note: { id: string }, body: object, version = 1) =>
  t
    .as(user)
    .patch(notePath(note), body)
    .set('If-Match', `"${String(version)}"`);

/** Reads the note straight from the database, to prove that a rejected write changed nothing. */
async function stored(note: { id: string }): Promise<TestNote | undefined> {
  const [row] = await t.db.select().from(notes).where(eq(notes.id, note.id));
  return row;
}

describe('creating a note', () => {
  it('is private and empty by default, and returns its ETag and location', async () => {
    const res = await t.as(author).post(notesPath(), { title: '  Idea  ' });
    expect(res.status).toBe(201);
    const { id } = res.body as { id: string };
    expect(res.body).toEqual({
      id: expect.any(String),
      teamId: team.id,
      author: { id: author.id, displayName: 'Author' },
      title: 'Idea',
      body: '',
      visibility: 'private',
      version: 1,
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
      updatedAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    expect(res.headers.etag).toBe('"1"');
    expect(res.headers.location).toBe(`/api/v1/teams/${team.id}/notes/${id}`);

    // Private means private: neither a teammate nor an admin can open it.
    expect((await t.as(author).get(notePath({ id }))).status).toBe(200);
    expectProblem(await t.as(member).get(notePath({ id })), 404, 'NOT_FOUND');
    expectProblem(await t.as(admin).get(notePath({ id })), 404, 'NOT_FOUND');
  });

  it('can be shared from the start', async () => {
    const res = await t
      .as(author)
      .post(notesPath(), { title: 'Plan', body: ' text ', visibility: 'team' });
    expect(res.body).toMatchObject({ body: ' text ', visibility: 'team' });

    const read = await t.as(member).get(notePath(res.body as { id: string }));
    expect(read.status).toBe(200);
    expect(read.headers.etag).toBe('"1"');
    expect(read.body).toEqual(res.body);
  });

  it('accepts the longest allowed title and body', async () => {
    const res = await t
      .as(author)
      .post(notesPath(), { title: 'x'.repeat(200), body: 'é'.repeat(50_000) });
    expect(res.status).toBe(201);
  });

  it.each([
    ['no title', {}],
    ['a blank title', { title: '   ' }],
    ['a title that is too long', { title: 'x'.repeat(201) }],
    ['a body that is too long', { title: 'x', body: 'x'.repeat(50_001) }],
    ['an unknown visibility', { title: 'x', visibility: 'public' }],
    // Accepting these silently would suggest that a caller can choose them.
    ['an author', { title: 'x', authorId: randomUUID() }],
    ['a NUL character, which Postgres cannot store', { title: 'a\u0000b' }],
  ])('rejects %s', async (_name, body) => {
    expectProblem(await t.as(author).post(notesPath(), body), 400, 'VALIDATION_ERROR');
  });
});

describe('reading a note', () => {
  it('answers 304 to If-None-Match while unchanged, but only to those who may see it', async () => {
    const note = await createNote(t.db, team, author);
    const read = (user: TestUser, etag: string) =>
      t.as(user).get(notePath(note)).set('If-None-Match', etag);
    expect((await read(author, '"1"')).status).toBe(304);
    expect((await read(author, '"0"')).status).toBe(200);
    expectProblem(await read(admin, '"1"'), 404, 'NOT_FOUND');
  });
});

describe('editing a note', () => {
  it('changes only the fields sent and increments the version', async () => {
    const note = await createNote(t.db, team, author, { title: 'Old', body: 'Keep me' });
    const res = await edit(author, note, { title: 'New' });
    expect(res.status).toBe(200);
    expect(res.headers.etag).toBe('"2"');
    expect(res.body).toMatchObject({
      title: 'New',
      body: 'Keep me',
      visibility: 'private',
      version: 2,
      author: { id: author.id, displayName: 'Author' },
    });
    expect((await t.as(author).get(notePath(note))).body).toEqual(res.body);
  });

  it('moves updatedAt forward and leaves createdAt alone', async () => {
    const created = new Date('2026-01-01T00:00:00.000Z');
    const note = await createNote(t.db, team, author, { createdAt: created, updatedAt: created });
    const res = await edit(author, note, { title: 'New' });
    expect(res.status).toBe(200);
    expect(res.body.createdAt).toBe(created.toISOString());
    expect(Date.parse(res.body.updatedAt as string)).toBeGreaterThan(created.getTime());
  });

  it('lets an admin edit a team note, which stays attributed to its author', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    const res = await edit(admin, note, { body: 'Fixed a typo' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ body: 'Fixed a typo', author: { id: author.id } });
  });

  it('does not let a plain member edit a team note', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    expectProblem(await edit(member, note, { body: 'Mine now' }), 403, 'FORBIDDEN');
    expect(await stored(note)).toEqual(note);
  });

  it.each([
    ['no fields', {}],
    ['an unknown field', { title: 'x', version: 9 }],
    ['a null title', { title: null }],
  ])('rejects %s', async (_name, body) => {
    const note = await createNote(t.db, team, author);
    expectProblem(await edit(author, note, body), 400, 'VALIDATION_ERROR');
  });
});

describe('sharing', () => {
  it('lets the author share a note and take it back', async () => {
    const note = await createNote(t.db, team, author);

    expect((await edit(author, note, { visibility: 'team' }, 1)).status).toBe(200);
    expect((await t.as(member).get(notePath(note))).status).toBe(200);

    expect((await edit(author, note, { visibility: 'private' }, 2)).status).toBe(200);
    expectProblem(await t.as(member).get(notePath(note)), 404, 'NOT_FOUND');
    // Not even an admin who could edit it a moment ago.
    expectProblem(await edit(admin, note, { body: 'x' }, 3), 404, 'NOT_FOUND');
  });

  it('is up to the author alone, admins included', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    expectProblem(await edit(admin, note, { visibility: 'private' }), 403, 'FORBIDDEN');
    // Sending the current value is refused too, and the title next to it is not applied.
    expectProblem(await edit(admin, note, { title: 'x', visibility: 'team' }), 403, 'FORBIDDEN');
    expect(await stored(note)).toEqual(note);
  });
});

describe('deleting a note', () => {
  it('is allowed for the author, without If-Match', async () => {
    const note = await createNote(t.db, team, author);
    expect((await t.as(author).delete(notePath(note))).status).toBe(204);
    expectProblem(await t.as(author).get(notePath(note)), 404, 'NOT_FOUND');
    expectProblem(await t.as(author).delete(notePath(note)), 404, 'NOT_FOUND');
  });

  it('is allowed for an admin only while the note is shared', async () => {
    const shared = await createNote(t.db, team, author, { visibility: 'team' });
    expect((await t.as(admin).delete(notePath(shared))).status).toBe(204);

    const hidden = await createNote(t.db, team, author);
    expectProblem(await t.as(admin).delete(notePath(hidden)), 404, 'NOT_FOUND');
    expect(await stored(hidden)).toEqual(hidden);
  });

  it('is refused for a plain member', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    expectProblem(await t.as(member).delete(notePath(note)), 403, 'FORBIDDEN');
    expect(await stored(note)).toEqual(note);
  });
});

describe('leaving the team', () => {
  it('keeps team notes, locks private ones, and restores access on rejoining', async () => {
    const leaver = await createUser(t.db);
    await addMember(t.db, team, leaver);
    const shared = await createNote(t.db, team, leaver, { visibility: 'team' });
    const hidden = await createNote(t.db, team, leaver);

    await t.db
      .delete(memberships)
      .where(and(eq(memberships.teamId, team.id), eq(memberships.userId, leaver.id)));
    expect((await t.as(member).get(notePath(shared))).status).toBe(200);
    // Being the author is not enough without a membership.
    expectProblem(await t.as(leaver).get(notePath(hidden)), 404, 'NOT_FOUND');

    await addMember(t.db, team, leaver);
    expect((await t.as(leaver).get(notePath(hidden))).status).toBe(200);
  });
});

describe('If-Match', () => {
  it.each([
    ['is missing', undefined],
    ['is *, which would allow a blind overwrite', '*'],
  ])('answers 428 when it %s', async (_name, header) => {
    const note = await createNote(t.db, team, author);
    const req = t.as(author).patch(notePath(note), { title: 'x' });
    if (header !== undefined) void req.set('If-Match', header);
    expectProblem(await req, 428, 'PRECONDITION_REQUIRED');
    expect(await stored(note)).toEqual(note);
  });

  it('answers 412 for a stale version and keeps the newer text', async () => {
    const note = await createNote(t.db, team, author);
    await edit(author, note, { title: 'First' }, 1);
    expectProblem(await edit(author, note, { title: 'Stale' }, 1), 412, 'PRECONDITION_FAILED');
    expect(await stored(note)).toMatchObject({ title: 'First', version: 2 });
  });
});

describe('the order of checks', () => {
  // Each request is wrong in several ways at once. The answer shows which check ran first.
  const badBody = { nope: true };

  it('asks for a login first', async () => {
    const res = await t.anonymous.patch('/teams/not-a-uuid/notes/not-a-uuid', badBody);
    expectProblem(res, 401, 'UNAUTHENTICATED');
  });

  it('then rejects malformed IDs, even for outsiders', async () => {
    const res = await t.as(outsider).patch(`${notesPath()}/not-a-uuid`, badBody);
    expectProblem(res, 400, 'VALIDATION_ERROR');
  });

  it('then hides the team from outsiders, before looking at the body or query', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    const client = t.as(outsider);
    expectProblem(await client.patch(notePath(note), badBody), 404, 'NOT_FOUND');
    expectProblem(await client.post(notesPath(), badBody), 404, 'NOT_FOUND');
    expectProblem(await client.get(`${notesPath()}?limit=0`), 404, 'NOT_FOUND');
  });

  it('then validates the body, before looking for the note', async () => {
    const res = await t.as(author).patch(notePath({ id: randomUUID() }), badBody);
    expectProblem(res, 400, 'VALIDATION_ERROR');
  });

  it('then answers the same 404 for a hidden and a missing note, not 428 or 412', async () => {
    const hidden = await createNote(t.db, team, author);
    const answers: unknown[] = [];
    for (const target of [hidden, { id: randomUUID() }]) {
      const noHeader = await t.as(admin).patch(notePath(target), { title: 'x' });
      const stale = await edit(admin, target, { title: 'x' }, 99);
      expectProblem(noHeader, 404, 'NOT_FOUND');
      expectProblem(stale, 404, 'NOT_FOUND');
      answers.push([noHeader.body, stale.body]);
    }
    expect(answers[0]).toEqual(answers[1]);
  });

  it('then checks permission, before If-Match', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    const res = await t.as(member).patch(notePath(note), { title: 'x' });
    expectProblem(res, 403, 'FORBIDDEN');
    expectProblem(await edit(member, note, { title: 'x' }, 99), 403, 'FORBIDDEN');
  });
});

describe('another team', () => {
  it('cannot reach a note by its ID, even through a team the caller administers', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    // The author is a member of both teams, so only the team filter can give this 404.
    const other = await createTeam(t.db, { admins: [author] });
    const path = `/teams/${other.id}/notes/${note.id}`;
    expectProblem(await t.as(author).get(path), 404, 'NOT_FOUND');
    expectProblem(
      await t.as(author).patch(path, { title: 'x' }).set('If-Match', '"1"'),
      404,
      'NOT_FOUND',
    );
    expectProblem(await t.as(author).delete(path), 404, 'NOT_FOUND');
    expect(await stored(note)).toEqual(note);
  });
});

describe('simultaneous requests', () => {
  it('lets exactly one of two edits of the same version succeed', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    const results = await Promise.all([
      edit(author, note, { title: 'From the author' }),
      edit(admin, note, { title: 'From the admin' }),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 412]);
    // The stored text is the winner's, so the loser's edit was not applied on top.
    const winner = results.find((res) => res.status === 200)?.body as { title: string };
    expect(await stored(note)).toMatchObject({ title: winner.title, version: 2 });
  });

  /**
   * Forces a race to happen in a fixed order: `change` runs in an open transaction, the request
   * starts and gets stuck behind its locks, and only then is the change committed.
   */
  async function requestDuring(
    change: (tx: Transaction) => Promise<unknown>,
    send: () => PromiseLike<Response>,
  ): Promise<Response> {
    let pending: Promise<Response> | undefined;
    await t.db.transaction(async (tx) => {
      await change(tx);
      pending = Promise.resolve(send());
      await expect
        .poll(
          async () => {
            const { rows } = await t.db.execute(sql`
              select 1 from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`);
            return rows.length;
          },
          { timeout: 10_000 },
        )
        .toBe(1);
    });
    if (!pending) throw new Error('The request was never sent');
    return pending;
  }

  it('does not let an admin edit or delete a note that is being made private', async () => {
    for (const send of [
      (note: TestNote) => edit(admin, note, { title: 'x' }),
      (note: TestNote) => t.as(admin).delete(notePath(note)),
    ]) {
      const note = await createNote(t.db, team, author, { visibility: 'team' });
      const res = await requestDuring(
        (tx) => tx.update(notes).set({ visibility: 'private' }).where(eq(notes.id, note.id)),
        () => send(note),
      );
      expectProblem(res, 404, 'NOT_FOUND');
      expect(await stored(note)).toMatchObject({ title: note.title, visibility: 'private' });
    }
  });

  it('uses the role the caller has once the note is free, not the one they started with', async () => {
    const demoted = await createUser(t.db);
    await addMember(t.db, team, demoted, 'admin');
    const isDemoted = and(eq(memberships.teamId, team.id), eq(memberships.userId, demoted.id));
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    const lock = (tx: Transaction) =>
      tx.select().from(notes).where(eq(notes.id, note.id)).for('update');

    const afterDemotion = await requestDuring(
      async (tx) => {
        await lock(tx);
        await tx.update(memberships).set({ role: 'member' }).where(isDemoted);
      },
      () => edit(demoted, note, { title: 'x' }),
    );
    expectProblem(afterDemotion, 403, 'FORBIDDEN');

    const afterRemoval = await requestDuring(
      async (tx) => {
        await lock(tx);
        await tx.delete(memberships).where(isDemoted);
      },
      () => edit(demoted, note, { title: 'x' }),
    );
    expectProblem(afterRemoval, 404, 'NOT_FOUND');
    // Recorded like any other request from outside the team (ADR 0012).
    const isTheirs = eq(auditEvents.actorId, demoted.id);
    const events = await t.db.select().from(auditEvents).where(isTheirs);
    expect(events.map((event) => event.action)).toContain('team.access');
    expect(await stored(note)).toEqual(note);
  });

  it('answers 404, not 500, when the team is deleted while a note is being created', async () => {
    const doomed = await createTeam(t.db, { members: [author] });
    const res = await requestDuring(
      (tx) => tx.delete(teams).where(eq(teams.id, doomed.id)),
      () => t.as(author).post(`/teams/${doomed.id}/notes`, { title: 'Too late' }),
    );
    expectProblem(res, 404, 'NOT_FOUND');
  });
});
