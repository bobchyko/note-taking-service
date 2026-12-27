/**
 * The version history of a note (ADR 0013): what is stored, who may see which version, restoring,
 * and what the audit log may say about it.
 *
 * The rule that matters most: sharing a note must not expose what it said while it was private,
 * neither directly nor through a count, a cursor, an error or an audit event.
 */
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateDatabase } from '../../src/db/migrate.js';
import { auditEvents, notes, noteVersions } from '../../src/db/schema.js';
import { seedDemoData } from '../../src/db/seed.js';
import { listVisibleNoteVersions } from '../../src/modules/notes/repository.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
import { createTestDatabase } from '../helpers/database.js';
import {
  createNote,
  createTeam,
  createUser,
  type TestTeam,
  type TestUser,
} from '../helpers/factories.js';

let t: TestApp;
let author: TestUser;
let member: TestUser;
let admin: TestUser;
let team: TestTeam;

beforeAll(async () => {
  t = await createTestApp();
  author = await createUser(t.db, { displayName: 'Author' });
  member = await createUser(t.db, { displayName: 'Member' });
  admin = await createUser(t.db, { displayName: 'Admin' });
});

afterAll(() => t.close());

// A fresh team for each test, so its audit log contains exactly what the test did.
beforeEach(async () => {
  team = await createTeam(t.db, { admins: [admin], members: [author, member] });
});

const notesPath = () => `/teams/${team.id}/notes`;
const versionsPath = (id: string, rest = '') => `${notesPath()}/${id}/versions${rest}`;

/** Creates a note through the API, so that its history is written by the app. */
async function create(body: object): Promise<string> {
  const res = await t.as(author).post(notesPath(), body);
  expect(res.status).toBe(201);
  return res.body.id as string;
}

/** Applies edits one after the other, starting from version `from`. Each must succeed. */
async function edit(user: TestUser, id: string, from: number, ...changes: object[]) {
  for (const [i, change] of changes.entries()) {
    const res = await t
      .as(user)
      .patch(`${notesPath()}/${id}`, change)
      .set('If-Match', `"${String(from + i)}"`);
    expect(res.status).toBe(200);
  }
}

const restore = (user: TestUser, id: string, version: number, current: number) =>
  t
    .as(user)
    .post(versionsPath(id, `/${String(version)}/restore`))
    .set('If-Match', `"${String(current)}"`);

/** The version numbers a user gets in the list. */
async function listedVersions(user: TestUser, id: string): Promise<number[]> {
  const res = await t.as(user).get(versionsPath(id));
  expect(res.status).toBe(200);
  return (res.body.items as { version: number }[]).map(({ version }) => version);
}

const storedVersions = (id: string) =>
  t.db
    .select()
    .from(noteVersions)
    .where(eq(noteVersions.noteId, id))
    .orderBy(asc(noteVersions.version));

const storedNote = async (id: string) =>
  (await t.db.select().from(notes).where(eq(notes.id, id)))[0];

/** What the team's admin reads in the audit log, oldest first. */
async function adminLog(): Promise<{ action: string; outcome: string; actorId: string }[]> {
  const res = await t.as(admin).get(`/teams/${team.id}/audit-events?limit=100`);
  expect(res.status).toBe(200);
  return (res.body.items as { action: string; outcome: string; actorId: string }[]).reverse();
}

/** Versions 1 and 2 are private drafts; the note is shared as version 3 and edited as version 4. */
async function createSharedAfterDrafts(): Promise<string> {
  const id = await create({ title: 'secret-title', body: 'secret-one' });
  await edit(
    author,
    id,
    1,
    { title: 'Plan', body: 'secret-two' },
    { body: 'public', visibility: 'team' },
    { body: 'public, edited' },
  );
  return id;
}

describe('what is stored', () => {
  it('is every version, with who made it, matching the note', async () => {
    const id = await create({ title: 'Plan', body: 'one', visibility: 'team' });
    await edit(admin, id, 1, { body: 'two' });
    await edit(author, id, 2, { visibility: 'private' });

    const base = { noteId: id, title: 'Plan' };
    const versions = await storedVersions(id);
    expect(versions).toMatchObject([
      { ...base, version: 1, body: 'one', visibility: 'team', createdBy: author.id },
      { ...base, version: 2, body: 'two', visibility: 'team', createdBy: admin.id },
      { ...base, version: 3, body: 'two', visibility: 'private', createdBy: author.id },
    ]);
    expect(versions.at(-1)?.createdAt).toEqual((await storedNote(id))?.updatedAt);
  });

  it('goes with the note, and with the team', async () => {
    const first = await create({ title: 'One' });
    const second = await create({ title: 'Two' });
    expect((await t.as(author).delete(`${notesPath()}/${first}`)).status).toBe(204);
    expect(await storedVersions(first)).toEqual([]);
    expect(await storedVersions(second)).toHaveLength(1);
    expect((await t.as(admin).delete(`/teams/${team.id}`)).status).toBe(204);
    expect(await storedVersions(second)).toEqual([]);
  });

  it('gains nothing from a rejected edit or restore', async () => {
    const id = await create({ title: 'Plan', visibility: 'team' });
    const stale = await t
      .as(author)
      .patch(`${notesPath()}/${id}`, { title: 'x' })
      .set('If-Match', '"9"');
    expectProblem(stale, 412, 'PRECONDITION_FAILED');
    expectProblem(await restore(member, id, 1, 1), 403, 'FORBIDDEN');
    expect(await storedVersions(id)).toHaveLength(1);
  });

  it('rolls back with the note when something later in the request fails', async () => {
    const id = await create({ title: 'Plan' });
    const total = await t.db.$count(noteVersions);
    // The audit event is written last. NOT VALID applies only to new rows, so its insert fails.
    await t.db.execute(sql`alter table audit_events add constraint broken check (false) not valid`);
    try {
      for (const res of [
        await t.as(author).post(notesPath(), { title: 'New' }),
        await t.as(author).patch(`${notesPath()}/${id}`, { title: 'x' }).set('If-Match', '"1"'),
        await restore(author, id, 1, 1),
      ]) {
        expectProblem(res, 500, 'INTERNAL_ERROR');
      }
      // Reading fails too, and without handing out the text.
      const read = await t.as(author).get(versionsPath(id, '/1'));
      expectProblem(read, 500, 'INTERNAL_ERROR');
      expect(read.text).not.toContain('Plan');
      expectProblem(await t.as(author).get(versionsPath(id)), 500, 'INTERNAL_ERROR');
    } finally {
      await t.db.execute(sql`alter table audit_events drop constraint broken`);
    }
    expect(await t.db.$count(noteVersions)).toBe(total);
    expect(await storedNote(id)).toMatchObject({ title: 'Plan', version: 1 });
  });

  it('includes the demo notes, which are inserted directly', async () => {
    await seedDemoData(t.deps);
    // Every note in this database must have its current version in the history.
    const missing = await t.db.execute(sql`
      select 1 from notes n left join note_versions v on v.note_id = n.id and v.version = n.version
      where v.note_id is null or v.title <> n.title or v.body <> n.body`);
    expect(missing.rows).toEqual([]);
  });
});

describe('reading versions', () => {
  it('lists metadata without the text, newest first, and returns the text of one', async () => {
    const id = await create({ title: 'Plan', body: 'one', visibility: 'team' });
    await edit(admin, id, 1, { title: 'Plan B', body: 'two' });

    const createdAt = expect.stringMatching(/^\d{4}-.*Z$/) as string;
    const second = {
      version: 2,
      title: 'Plan B',
      visibility: 'team',
      createdBy: { id: admin.id, displayName: 'Admin' },
      createdAt,
    };
    const first = {
      ...second,
      version: 1,
      title: 'Plan',
      createdBy: { id: author.id, displayName: 'Author' },
    };
    const list = await t.as(member).get(versionsPath(id));
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ items: [second, first], nextCursor: null });

    const one = await t.as(member).get(versionsPath(id, '/1'));
    expect(one.status).toBe(200);
    expect(one.body).toEqual({ ...first, body: 'one' });
    // It is not the note's current ETag, so sending one would invite mistakes.
    expect(one.headers.etag).toBeUndefined();
  });

  it('pages without repeats, gaps or signs of hidden versions', async () => {
    const id = await create({ title: 'v1', visibility: 'team' });
    // Shared versions: 1, 2, 5, 6. Private ones: 3, 4.
    await edit(
      author,
      id,
      1,
      { title: 'v2' },
      { visibility: 'private' },
      { title: 'v4' },
      { visibility: 'team' },
      { title: 'v6' },
    );

    const pages = async (user: TestUser): Promise<number[][]> => {
      const result: number[][] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
        const res = await t.as(user).get(versionsPath(id, `?limit=2${query}`));
        expect(res.status).toBe(200);
        result.push((res.body.items as { version: number }[]).map(({ version }) => version));
        cursor = res.body.nextCursor as string | null;
      } while (cursor !== null && result.length < 10);
      return result;
    };
    expect(await pages(author)).toEqual([
      [6, 5],
      [4, 3],
      [2, 1],
    ]);
    // Full pages, and no empty last page: nothing tells how many versions were skipped.
    expect(await pages(member)).toEqual([
      [6, 5],
      [2, 1],
    ]);
  });

  it('rejects malformed versions, parameters and cursors', async () => {
    const id = await create({ title: 'Plan' });
    for (const bad of ['0', '-1', '1.5', '1e0', '01', 'x', '2147483648', '99999999999']) {
      expectProblem(await t.as(author).get(versionsPath(id, `/${bad}`)), 400, 'VALIDATION_ERROR');
    }
    expectProblem(await t.as(author).get(versionsPath(id, '?limit=0')), 400, 'VALIDATION_ERROR');
    expectProblem(await t.as(author).get(versionsPath(id, '?q=x')), 400, 'VALIDATION_ERROR');
    const encoded = ['[99999999999]', '[0]', '[1,2]', '["2026-01-01T00:00:00.000Z","x"]'].map(
      (json) => Buffer.from(json).toString('base64url'),
    );
    for (const cursor of ['wrong', ...encoded]) {
      const res = await t.as(author).get(versionsPath(id, `?cursor=${cursor}`));
      expectProblem(res, 400, 'INVALID_CURSOR');
    }
    // Checked before membership, like any malformed ID, so it says nothing about the team.
    const outsider = await createUser(t.db);
    expectProblem(await t.as(outsider).get(versionsPath(id, '/x')), 400, 'VALIDATION_ERROR');
    // The largest valid number is simply a version that does not exist.
    expectProblem(await t.as(author).get(versionsPath(id, '/2147483647')), 404, 'NOT_FOUND');
  });

  it('are ordered by number, even if their times say otherwise', async () => {
    const id = await create({ title: 'One' });
    await edit(author, id, 1, { title: 'Two' });
    // An edit that waited for a lock is stamped with the time it started waiting.
    await t.db
      .update(noteVersions)
      .set({ createdAt: new Date('2020-01-01T00:00:00Z') })
      .where(and(eq(noteVersions.noteId, id), eq(noteVersions.version, 2)));
    const res = await t.as(author).get(versionsPath(id));
    expect((res.body.items as { version: number }[]).map((v) => v.version)).toEqual([2, 1]);
  });

  it('hides shared versions from teammates in the query itself once the note is private', async () => {
    const id = await create({ title: 'Plan', visibility: 'team' });
    await edit(author, id, 1, { visibility: 'private' });
    // Called directly, because the endpoint checks the note first. This filter is what counts when
    // the author stops sharing between that check and this query.
    const list = (userId: string) =>
      listVisibleNoteVersions(t.db, { teamId: team.id, noteId: id, userId, limit: 10 });
    expect(await list(member.id)).toEqual([]);
    expect(await list(author.id)).toHaveLength(2);
  });

  it("does not reach another team's note through this team's URL", async () => {
    const other = await createTeam(t.db, { members: [author] });
    const note = await createNote(t.db, other, author, { visibility: 'team' });
    for (const res of [
      await t.as(author).get(versionsPath(note.id)),
      await t.as(author).get(versionsPath(note.id, '/1')),
      await restore(author, note.id, 1, 1),
    ]) {
      expectProblem(res, 404, 'NOT_FOUND');
    }
  });
});

describe('private drafts of a note that was shared later', () => {
  it('are visible to the author only', async () => {
    const id = await createSharedAfterDrafts();
    expect(await listedVersions(author, id)).toEqual([4, 3, 2, 1]);
    expect((await t.as(author).get(versionsPath(id, '/1'))).body).toMatchObject({
      title: 'secret-title',
      body: 'secret-one',
      visibility: 'private',
    });

    for (const user of [member, admin]) {
      const list = await t.as(user).get(versionsPath(id));
      expect((list.body.items as { version: number }[]).map((v) => v.version)).toEqual([4, 3]);
      expect(list.text).not.toContain('secret');
      // A cursor made up to start among the drafts gets nothing either.
      const cursor = Buffer.from('[3]').toString('base64url');
      const forged = await t.as(user).get(versionsPath(id, `?cursor=${cursor}`));
      expect(forged.body).toEqual({ items: [], nextCursor: null });

      const missing = await t.as(user).get(versionsPath(id, '/99'));
      expectProblem(missing, 404, 'NOT_FOUND');
      for (const version of [1, 2]) {
        const hidden = await t.as(user).get(versionsPath(id, `/${String(version)}`));
        // The same answer as for a version that does not exist.
        expect({ status: hidden.status, body: hidden.body }).toEqual({
          status: missing.status,
          body: missing.body,
        });
      }
      for (const version of [3, 4]) {
        expect((await t.as(user).get(versionsPath(id, `/${String(version)}`))).status).toBe(200);
      }
    }
  });

  it('cannot be restored by an admin, whatever If-Match says', async () => {
    const id = await createSharedAfterDrafts();
    const before = await storedNote(id);
    for (const header of [undefined, '"4"', '"1"']) {
      const attempt = (version: number) => {
        const req = t.as(admin).post(versionsPath(id, `/${String(version)}/restore`));
        return header === undefined ? req : req.set('If-Match', header);
      };
      const missing = await attempt(99);
      expectProblem(missing, 404, 'NOT_FOUND');
      expect((await attempt(1)).body).toEqual(missing.body);
    }
    expect(await storedNote(id)).toEqual(before);
    expect(await storedVersions(id)).toHaveLength(4);
  });

  it('look the same as any other version to a member trying to restore', async () => {
    const id = await createSharedAfterDrafts();
    const [hidden, visible, missing] = [
      await restore(member, id, 1, 4),
      await restore(member, id, 3, 4),
      await restore(member, id, 99, 4),
    ];
    expectProblem(hidden, 403, 'FORBIDDEN');
    expect(visible.body).toEqual(hidden.body);
    expect(missing.body).toEqual(hidden.body);
  });

  it('stay hidden through un-sharing and sharing again', async () => {
    const id = await createSharedAfterDrafts();
    await edit(author, id, 4, { visibility: 'private' }, { body: 'secret-three' });
    // While the note is private, even its shared versions are gone for everyone else.
    for (const user of [member, admin]) {
      expectProblem(await t.as(user).get(versionsPath(id)), 404, 'NOT_FOUND');
      expectProblem(await t.as(user).get(versionsPath(id, '/3')), 404, 'NOT_FOUND');
      expectProblem(await restore(user, id, 3, 6), 404, 'NOT_FOUND');
    }
    await edit(author, id, 6, { body: 'public again', visibility: 'team' });
    for (const user of [member, admin]) {
      expect(await listedVersions(user, id)).toEqual([7, 4, 3]);
      for (const version of [1, 2, 5, 6]) {
        const res = await t.as(user).get(versionsPath(id, `/${String(version)}`));
        expectProblem(res, 404, 'NOT_FOUND');
      }
    }
    expect(await listedVersions(author, id)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });
});

describe('restoring', () => {
  it('adds a new version with the old title and body, and can be undone', async () => {
    const id = await create({ title: 'Good', body: 'good', visibility: 'team' });
    await edit(author, id, 1, { title: 'Bad', body: 'bad' });

    const res = await restore(admin, id, 1, 2);
    expect(res.status).toBe(200);
    expect(res.headers.etag).toBe('"3"');
    expect(res.body).toMatchObject({
      title: 'Good',
      body: 'good',
      version: 3,
      author: { id: author.id },
    });
    expect((await t.as(member).get(`${notesPath()}/${id}`)).body).toEqual(res.body);
    expect((await storedVersions(id)).map((v) => [v.title, v.createdBy])).toEqual([
      ['Good', author.id],
      ['Bad', author.id],
      ['Good', admin.id],
    ]);

    expect((await restore(author, id, 2, 3)).body).toMatchObject({ title: 'Bad', version: 4 });
  });

  it('never changes who can see the note', async () => {
    const id = await create({ title: 'Shared', visibility: 'team' });
    await edit(author, id, 1, { visibility: 'private' });
    // Version 1 was shared, but restoring it must not share the note again.
    expect((await restore(author, id, 1, 2)).body).toMatchObject({ visibility: 'private' });
    expectProblem(await t.as(member).get(`${notesPath()}/${id}`), 404, 'NOT_FOUND');
  });

  it('lets the author publish a private draft, without exposing the draft itself', async () => {
    const id = await createSharedAfterDrafts();
    const res = await restore(author, id, 1, 4);
    expect(res.body).toMatchObject({ body: 'secret-one', visibility: 'team', version: 5 });
    expect((await t.as(member).get(versionsPath(id, '/5'))).body).toMatchObject({
      body: 'secret-one',
    });
    expectProblem(await t.as(member).get(versionsPath(id, '/1')), 404, 'NOT_FOUND');
  });

  it('needs the current ETag of the note', async () => {
    const id = await create({ title: 'One' });
    await edit(author, id, 1, { title: 'Two' });
    const without = await t.as(author).post(versionsPath(id, '/1/restore'));
    expectProblem(without, 428, 'PRECONDITION_REQUIRED');
    expectProblem(await restore(author, id, 1, 1), 412, 'PRECONDITION_FAILED');
    // A version that does not exist is reported first.
    expectProblem(await t.as(author).post(versionsPath(id, '/9/restore')), 404, 'NOT_FOUND');
    expect(await storedVersions(id)).toHaveLength(2);
  });

  it('lets exactly one of two simultaneous restores win', async () => {
    const id = await create({ title: 'One', visibility: 'team' });
    await edit(author, id, 1, { title: 'Two' });

    // Hold the note's lock until both requests wait for it, so that they really overlap.
    let pending: Promise<{ status: number }[]> | undefined;
    await t.db.transaction(async (tx) => {
      await tx.select().from(notes).where(eq(notes.id, id)).for('update');
      pending = Promise.all([restore(author, id, 1, 2), restore(admin, id, 1, 2)]);
      await expect
        .poll(
          async () => {
            // On another connection: Postgres caches this view within a transaction.
            const waiting = await t.db.execute(sql`
              select 1 from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`);
            return waiting.rows.length;
          },
          { timeout: 10_000 },
        )
        .toBe(2);
    });
    expect((await pending)?.map(({ status }) => status).sort()).toEqual([200, 412]);
    expect((await storedVersions(id)).map(({ version }) => version)).toEqual([1, 2, 3]);
  });
});

describe('the audit log', () => {
  it('shows admins the use of shared versions, and restores', async () => {
    const id = await create({ title: 'One', body: 'same', visibility: 'team' });
    await edit(author, id, 1, { title: 'Two' });
    await t.as(member).get(versionsPath(id));
    await t.as(member).get(versionsPath(id, '/1'));
    await restore(member, id, 1, 2);
    await restore(admin, id, 1, 2);

    const allowed = { outcome: 'allowed', noteId: id, noteIds: null };
    expect((await adminLog()).slice(2)).toMatchObject([
      { ...allowed, action: 'note.list-versions', actorId: member.id },
      { ...allowed, action: 'note.view-version', actorId: member.id },
      { action: 'note.restore-version', actorId: member.id, outcome: 'denied', noteId: id },
      {
        ...allowed,
        action: 'note.restore-version',
        actorId: admin.id,
        changedFields: ['title'],
      },
    ]);
  });

  it('records the use of private drafts, but does not show it to admins', async () => {
    const id = await createSharedAfterDrafts();
    const before = await adminLog();
    const known = new Set(
      (await t.db.select().from(auditEvents).where(eq(auditEvents.teamId, team.id))).map(
        (event) => event.id,
      ),
    );
    await t.as(author).get(versionsPath(id, '/1'));
    await t.as(member).get(versionsPath(id, '/1'));
    await t.as(admin).get(versionsPath(id, '/2'));
    await restore(admin, id, 1, 4);

    const recorded = (
      await t.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.teamId, team.id))
        .orderBy(asc(auditEvents.createdAt))
    ).filter((event) => !known.has(event.id));
    const draft = { noteId: id, noteVisibility: 'private' };
    expect(recorded).toMatchObject([
      { ...draft, action: 'note.view-version', actorId: author.id, outcome: 'allowed' },
      { ...draft, action: 'note.view-version', actorId: member.id, outcome: 'denied' },
      { ...draft, action: 'note.view-version', actorId: admin.id, outcome: 'denied' },
      { ...draft, action: 'note.restore-version', actorId: admin.id, outcome: 'denied' },
    ]);
    // Not even their own refused attempts: those would confirm that the draft exists.
    expect(await adminLog()).toEqual(before);
  });

  it('gives a restored draft and a restored shared version the same event', async () => {
    const id = await createSharedAfterDrafts();
    await restore(author, id, 1, 4);
    await restore(author, id, 3, 5);
    const [draft, shared] = (await adminLog()).slice(-2);
    expect(draft).toMatchObject({ action: 'note.restore-version', outcome: 'allowed' });
    // Apart from what identifies the event itself, nothing differs.
    expect({ ...draft, id: '', createdAt: '' }).toEqual({ ...shared, id: '', createdAt: '' });
  });

  it('hides everything about the history of a note that is private', async () => {
    const id = await create({ title: 'Plan', visibility: 'team' });
    await edit(author, id, 1, { visibility: 'private' });
    const before = await adminLog();
    await t.as(author).get(versionsPath(id));
    await t.as(author).get(versionsPath(id, '/1'));
    await restore(author, id, 1, 2);
    await t.as(admin).get(versionsPath(id));
    await t.as(admin).get(versionsPath(id, '/1'));
    await restore(admin, id, 1, 3);
    expect(await adminLog()).toEqual(before);
    expect(await t.db.$count(auditEvents, eq(auditEvents.noteId, id))).toBe(8);
  });

  it('does not record versions or notes that do not exist', async () => {
    const id = await create({ title: 'Plan', visibility: 'team' });
    const count = () => t.db.$count(auditEvents, eq(auditEvents.teamId, team.id));
    const before = await count();
    await t.as(member).get(versionsPath(id, '/9'));
    await restore(admin, id, 9, 1);
    await t.as(member).get(versionsPath(randomUUID()));
    expect(await count()).toBe(before);
  });
});

describe('the migration', () => {
  it('gives existing notes their current version, credited to whoever last changed them', async () => {
    const database = await createTestDatabase({ empty: true });
    const pool = new pg.Pool({ connectionString: database.url });
    const source = fileURLToPath(new URL('../../drizzle', import.meta.url));
    const folder = await mkdtemp(path.join(tmpdir(), 'migrations-'));
    try {
      // The real migrations, up to the one before the version history.
      await cp(source, folder, { recursive: true });
      const journalPath = path.join(folder, 'meta', '_journal.json');
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
        entries: { tag: string }[];
      };
      const index = journal.entries.findIndex(({ tag }) => tag === '0003_note_versions');
      expect(index).toBeGreaterThan(0);
      journal.entries = journal.entries.slice(0, index);
      await writeFile(journalPath, JSON.stringify(journal));
      await migrate(drizzle(pool), { migrationsFolder: folder });

      await pool.query(`
        with u as (insert into users (email, display_name, password_hash)
                   values ('old@example.com', 'Old', 'x') returning id),
             t as (insert into teams (name) values ('Old team') returning id)
        insert into notes (team_id, author_id, title, body, visibility, version, updated_at)
        select t.id, u.id, v.title, v.body, v.visibility, v.version, '2026-01-02T03:04:05.678Z'
        from u, t, (values ('New', '', 'private', 1), ('Edited', 'text', 'team', 7))
          as v (title, body, visibility, version)`);

      // An admin edited the shared note, then somebody read it and was refused an edit. Only the edit
      // may count. The other note has no events, as if it were older than the audit log.
      await pool.query(`
        with a as (insert into users (email, display_name, password_hash)
                   values ('admin@example.com', 'Admin', 'x') returning id),
             n as (select id, team_id, author_id from notes where title = 'Edited')
        insert into audit_events
          (team_id, actor_id, action, outcome, note_id, note_visibility, created_at)
        select n.team_id, case when v.by_admin then a.id else n.author_id end,
               v.action, v.outcome, n.id, 'team', v.at::timestamptz
        from n, a, (values
          ('note.create', 'allowed', false, '2026-01-01T00:00:00Z'),
          ('note.update', 'allowed', true, '2026-01-02T00:00:00Z'),
          ('note.view', 'allowed', false, '2026-01-03T00:00:00Z'),
          ('note.update', 'denied', false, '2026-01-04T00:00:00Z')
        ) as v (action, outcome, by_admin, at)`);

      await migrateDatabase(pool);

      const result = await pool.query(`
        select v.version, v.title, v.body, v.visibility, u.display_name as made_by,
               v.created_at = n.updated_at as same_time
        from note_versions v join notes n on n.id = v.note_id join users u on u.id = v.created_by
        order by v.version`);
      const base = { same_time: true };
      expect(result.rows).toEqual([
        { ...base, version: 1, title: 'New', body: '', visibility: 'private', made_by: 'Old' },
        {
          ...base,
          version: 7,
          title: 'Edited',
          body: 'text',
          visibility: 'team',
          made_by: 'Admin',
        },
      ]);
    } finally {
      await pool.end();
      await database.drop();
      await rm(folder, { recursive: true });
    }
  });
});
