/**
 * The audit log (ADR 0012): what is recorded, that it cannot be skipped or changed, and that
 * reading it never tells an admin about a private note.
 *
 * Most tests read the table directly, because the endpoint hides some events on purpose.
 */
import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { Response } from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getPgError } from '../../src/db/errors.js';
import { auditEvents, notes } from '../../src/db/schema.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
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
let outsider: TestUser;
let team: TestTeam;

beforeAll(async () => {
  t = await createTestApp();
  author = await createUser(t.db);
  member = await createUser(t.db);
  admin = await createUser(t.db);
  outsider = await createUser(t.db);
});

afterAll(() => t.close());

// A fresh team for each test, so its log contains exactly what the test did.
beforeEach(async () => {
  team = await createTeam(t.db, { admins: [admin], members: [author, member] });
});

const notesPath = () => `/teams/${team.id}/notes`;
const notePath = (id: string) => `${notesPath()}/${id}`;
const auditPath = (query = '') => `/teams/${team.id}/audit-events${query}`;

const edit = (user: TestUser, id: string, body: object, version = 1) =>
  t
    .as(user)
    .patch(notePath(id), body)
    .set('If-Match', `"${String(version)}"`);

/** Everything recorded for the team, hidden events included, oldest first. */
const recorded = () =>
  t.db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.teamId, team.id))
    .orderBy(asc(auditEvents.createdAt));

interface ListedEvent {
  id: string;
  action: string;
  noteId: string | null;
}

/** What the team's admin sees, newest first. */
async function listed(): Promise<ListedEvent[]> {
  const res = await t.as(admin).get(auditPath('?limit=100'));
  expect(res.status).toBe(200);
  return res.body.items as ListedEvent[];
}

const storedNote = async (id: string) =>
  (await t.db.select().from(notes).where(eq(notes.id, id)))[0];

describe('allowed actions', () => {
  it('records creating, viewing, editing, sharing, un-sharing and deleting, with who did it', async () => {
    const created = await t.as(author).post(notesPath(), { title: 'Plan' });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    expect((await edit(author, id, { title: 'Plan B', body: 'x' }, 1)).status).toBe(200);
    expect((await edit(author, id, { visibility: 'team' }, 2)).status).toBe(200);
    expect((await t.as(member).get(notePath(id))).status).toBe(200);
    expect((await edit(admin, id, { body: 'y' }, 3)).status).toBe(200);
    expect((await edit(author, id, { visibility: 'private' }, 4)).status).toBe(200);
    expect((await t.as(author).delete(notePath(id))).status).toBe(204);

    const base = { outcome: 'allowed', noteId: id, noteIds: null };
    const nothingChanged = { changedFields: null };
    expect(await recorded()).toMatchObject([
      { ...base, ...nothingChanged, action: 'note.create', actorId: author.id },
      { ...base, action: 'note.update', actorId: author.id, changedFields: ['title', 'body'] },
      { ...base, action: 'note.share', actorId: author.id, changedFields: ['visibility'] },
      { ...base, ...nothingChanged, action: 'note.view', actorId: member.id },
      { ...base, action: 'note.update', actorId: admin.id, changedFields: ['body'] },
      { ...base, action: 'note.unshare', actorId: author.id, changedFields: ['visibility'] },
      { ...base, ...nothingChanged, action: 'note.delete', actorId: author.id },
    ]);
    // Sharing and un-sharing count as team-visible; everything else has the visibility it had.
    expect((await recorded()).map((event) => event.noteVisibility)).toEqual([
      'private',
      'private',
      'team',
      'team',
      'team',
      'team',
      'private',
    ]);
  });

  it('lists only fields whose value really changed', async () => {
    const note = await createNote(t.db, team, author, { title: 'Same', visibility: 'team' });
    await edit(author, note.id, { title: 'Same', body: 'new', visibility: 'team' });
    // Sending the current visibility again is not sharing.
    expect(await recorded()).toMatchObject([{ action: 'note.update', changedFields: ['body'] }]);
  });

  it('records one event per list or search, naming the shared notes only', async () => {
    const shared = await createNote(t.db, team, author, { title: 'zebra', visibility: 'team' });
    await createNote(t.db, team, author, { title: 'zebra private' });

    const list = await t.as(author).get(notesPath());
    expect(list.body.items).toHaveLength(2);
    await t.as(author).get(`${notesPath()}?q=zebra`);
    await t.as(member).get(`${notesPath()}?q=nothing`);

    const event = { action: 'note.list', outcome: 'allowed', noteId: null };
    expect(await recorded()).toMatchObject([
      { ...event, actorId: author.id, noteIds: [shared.id] },
      { ...event, actorId: author.id, noteIds: [shared.id] },
      { ...event, actorId: member.id, noteIds: [] },
    ]);
  });

  it('does not record requests that failed for another reason than permission', async () => {
    const note = await createNote(t.db, team, author);
    expectProblem(await edit(author, note.id, { title: 'x' }, 9), 412, 'PRECONDITION_FAILED');
    expectProblem(await t.as(author).post(notesPath(), {}), 400, 'VALIDATION_ERROR');
    expectProblem(await t.as(member).get(notePath(randomUUID())), 404, 'NOT_FOUND');
    expectProblem(await t.as(member).delete(notePath(randomUUID())), 404, 'NOT_FOUND');
    expect(await recorded()).toEqual([]);
  });
});

describe('denied attempts', () => {
  it('survive the rollback of the refused request', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    expectProblem(await edit(member, note.id, { title: 'x' }), 403, 'FORBIDDEN');
    expectProblem(await t.as(member).delete(notePath(note.id)), 403, 'FORBIDDEN');
    expectProblem(await edit(admin, note.id, { visibility: 'private' }), 403, 'FORBIDDEN');

    const event = { outcome: 'denied', noteId: note.id, noteVisibility: 'team' };
    expect(await recorded()).toMatchObject([
      { ...event, action: 'note.update', actorId: member.id, changedFields: ['title'] },
      { ...event, action: 'note.delete', actorId: member.id },
      { ...event, action: 'note.unshare', actorId: admin.id, changedFields: ['visibility'] },
    ]);
    expect(await storedNote(note.id)).toEqual(note);
  });

  it('are recorded for hidden notes, but not shown to admins', async () => {
    const note = await createNote(t.db, team, author);
    expectProblem(await t.as(admin).get(notePath(note.id)), 404, 'NOT_FOUND');
    expectProblem(await edit(admin, note.id, { visibility: 'team' }), 404, 'NOT_FOUND');
    expectProblem(await t.as(member).delete(notePath(note.id)), 404, 'NOT_FOUND');

    const event = { outcome: 'denied', noteId: note.id, noteVisibility: 'private' };
    expect(await recorded()).toMatchObject([
      { ...event, action: 'note.view', actorId: admin.id },
      { ...event, action: 'note.share', actorId: admin.id },
      { ...event, action: 'note.delete', actorId: member.id },
    ]);
    expect(await listed()).toEqual([]);
  });

  it('are recorded when an outsider uses any URL of a real team', async () => {
    const note = await createNote(t.db, team, author);
    for (const path of [`/teams/${team.id}`, notesPath(), notePath(note.id), auditPath()]) {
      expectProblem(await t.as(outsider).get(path), 404, 'NOT_FOUND');
    }
    const event = { action: 'team.access', outcome: 'denied', actorId: outsider.id, noteId: null };
    // The note's ID is not recorded, because admins can read these events and the note is private.
    expect(await recorded()).toMatchObject([event, event, event, event]);
    expect(await listed()).toHaveLength(4);
  });

  it('are not recorded for a team that does not exist', async () => {
    const missing = randomUUID();
    expectProblem(await t.as(outsider).get(`/teams/${missing}/notes`), 404, 'NOT_FOUND');
    expect(await t.db.$count(auditEvents, eq(auditEvents.teamId, missing))).toBe(0);
  });
});

describe('when the audit log cannot be written', () => {
  // NOT VALID skips existing rows but applies to every new one, so all inserts fail.
  beforeEach(async () => {
    await t.db.execute(sql`alter table audit_events add constraint broken check (false) not valid`);
    return () => t.db.execute(sql`alter table audit_events drop constraint broken`);
  });

  it('undoes the change to the note', async () => {
    const note = await createNote(t.db, team, author);
    for (const res of [
      await t.as(author).post(notesPath(), { title: 'New' }),
      await edit(author, note.id, { title: 'Changed' }),
      await t.as(author).delete(notePath(note.id)),
    ]) {
      expectProblem(res, 500, 'INTERNAL_ERROR');
    }
    expect(await t.db.select().from(notes).where(eq(notes.teamId, team.id))).toEqual([note]);
  });

  it('does not hand out the note', async () => {
    const note = await createNote(t.db, team, author, { title: 'Unread' });
    for (const path of [notePath(note.id), notesPath()]) {
      const res = await t.as(author).get(path);
      expectProblem(res, 500, 'INTERNAL_ERROR');
      expect(res.text).not.toContain('Unread');
    }
  });
});

describe('when a refusal cannot be recorded', () => {
  beforeEach(async () => {
    await t.db.execute(sql`alter table audit_events add constraint broken check (false) not valid`);
    return () => t.db.execute(sql`alter table audit_events drop constraint broken`);
  });

  it('fails the request instead of refusing it silently', async () => {
    const hidden = await createNote(t.db, team, author);
    // One request for each place that records refusals: reading, changing, and the team check.
    for (const res of [
      await t.as(member).get(notePath(hidden.id)),
      await t.as(member).delete(notePath(hidden.id)),
      await t.as(outsider).get(notesPath()),
    ]) {
      expectProblem(res, 500, 'INTERNAL_ERROR');
    }
  });
});

describe('a list event', () => {
  it('names only the notes on the page, not the extra one read to look for a next page', async () => {
    await createNote(t.db, team, author, { visibility: 'team' });
    await createNote(t.db, team, author, { visibility: 'team' });
    const res = await t.as(member).get(`${notesPath()}?limit=1`);
    const items = res.body.items as { id: string }[];
    expect(items).toHaveLength(1);
    expect((await recorded()).map((event) => event.noteIds)).toEqual([[items[0]?.id]]);
  });
});

describe('when the change to the note cannot be saved', () => {
  // A deferred trigger runs at COMMIT, after the audit event has been inserted. An event written
  // outside the transaction would already be saved by then.
  beforeEach(async () => {
    await t.db.execute(sql`
      create function fail_commit() returns trigger language plpgsql as
        $$ begin raise exception 'commit refused'; end $$;
      create constraint trigger fail_commit after insert or update or delete on notes
        deferrable initially deferred for each row execute function fail_commit()`);
    return () => t.db.execute(sql`drop function fail_commit cascade`);
  });

  it('leaves no event that claims it happened', async () => {
    // The trigger would also refuse the factory's insert, so it is off for this one row.
    await t.db.execute(sql`alter table notes disable trigger fail_commit`);
    const note = await createNote(t.db, team, author);
    await t.db.execute(sql`alter table notes enable trigger fail_commit`);

    for (const res of [
      await t.as(author).post(notesPath(), { title: 'New' }),
      await edit(author, note.id, { title: 'Changed' }),
      await t.as(author).delete(notePath(note.id)),
    ]) {
      expectProblem(res, 500, 'INTERNAL_ERROR');
    }
    expect(await recorded()).toEqual([]);
  });
});

describe('the table', () => {
  it('rejects UPDATE, DELETE and TRUNCATE', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    await t.as(author).get(notePath(note.id));
    const before = await recorded();
    expect(before).toHaveLength(1);

    for (const statement of [
      sql`update audit_events set outcome = 'denied'`,
      sql`delete from audit_events`,
      sql`truncate audit_events`,
    ]) {
      const error: unknown = await t.db.execute(statement).catch((reason: unknown) => reason);
      expect(getPgError(error)?.message).toContain('append-only');
    }
    expect(await recorded()).toEqual(before);
  });

  it('keeps events after the note and the team are deleted', async () => {
    const note = await createNote(t.db, team, author, { visibility: 'team' });
    expect((await t.as(author).delete(notePath(note.id))).status).toBe(204);
    expect(await listed()).toMatchObject([{ action: 'note.delete', noteId: note.id }]);

    expect((await t.as(admin).delete(`/teams/${team.id}`)).status).toBe(204);
    expect(await recorded()).toMatchObject([{ action: 'note.delete', noteId: note.id }]);
  });

  it('contains no title, body, search text or token', async () => {
    const created = await t
      .as(author)
      .post(notesPath(), { title: 'marker-title', body: 'marker-body', visibility: 'team' });
    const id = created.body.id as string;
    await edit(author, id, { title: 'marker-title-2', body: 'marker-body-2' });
    await edit(member, id, { title: 'marker-title-3' });
    await t.as(member).get(`${notesPath()}?q=marker-search`);
    await t.as(member).get(notePath(id));

    // Whole rows as text, so a column added later is covered too.
    const rows = await t.db.execute<{ row: string }>(
      sql`select audit_events::text as row from audit_events where team_id = ${team.id}`,
    );
    expect(rows.rows).toHaveLength(5);
    for (const { row } of rows.rows) {
      expect(row).not.toContain('marker');
      expect(row).not.toContain(author.token);
      expect(row).not.toContain(member.token);
    }
  });
});

describe('reading the log', () => {
  it('is for admins of the team only', async () => {
    expect((await t.as(admin).get(auditPath())).body).toEqual({ items: [], nextCursor: null });
    expectProblem(await t.as(member).get(auditPath()), 403, 'FORBIDDEN');
    expectProblem(await t.as(outsider).get(auditPath()), 404, 'NOT_FOUND');
    expectProblem(await t.anonymous.get(auditPath()), 401, 'UNAUTHENTICATED');
  });

  it('shows nothing of a private note, whatever its author does with it', async () => {
    const created = await t.as(author).post(notesPath(), { title: 'Secret' });
    const id = created.body.id as string;
    await t.as(author).get(notePath(id));
    await edit(author, id, { body: 'x' });
    await t.as(author).get(notesPath());
    await t.as(author).delete(notePath(id));
    expect(await recorded()).toHaveLength(5);

    const res: Response = await t.as(admin).get(auditPath());
    expect(res.body.items).toMatchObject([{ action: 'note.list', noteIds: [] }]);
    expect(res.text).not.toContain(id);
  });

  it('shows a note shared for a while only from sharing to un-sharing', async () => {
    const created = await t.as(author).post(notesPath(), { title: 'Draft' });
    const id = created.body.id as string;
    await edit(author, id, { body: 'x' }, 1);
    await edit(author, id, { visibility: 'team' }, 2);
    await t.as(member).get(notePath(id));
    await edit(author, id, { visibility: 'private' }, 3);
    // From here on the note is private again, including the admin's own failed attempt.
    await edit(author, id, { body: 'y' }, 4);
    await t.as(author).get(notePath(id));
    await t.as(admin).get(notePath(id));
    await t.as(author).delete(notePath(id));

    expect((await listed()).map((event) => event.action)).toEqual([
      'note.unshare',
      'note.view',
      'note.share',
    ]);
  });

  it('does not show events of another team', async () => {
    const other = await createTeam(t.db, { admins: [author] });
    const note = await createNote(t.db, other, author, { visibility: 'team' });
    await t.as(author).get(`/teams/${other.id}/notes/${note.id}`);
    expect(await listed()).toEqual([]);
  });

  it('pages newest first, without repeats, gaps or signs of hidden events', async () => {
    const at = new Date('2026-01-01T00:00:00.000Z');
    const noteId = randomUUID();
    // Equal timestamps, so only the ID orders them, mixed with as many hidden events.
    await t.db.insert(auditEvents).values(
      Array.from({ length: 10 }, (_, i) => ({
        teamId: team.id,
        actorId: author.id,
        action: 'note.view' as const,
        outcome: 'allowed' as const,
        noteId,
        noteVisibility: i % 2 === 0 ? ('team' as const) : ('private' as const),
        createdAt: i < 8 ? at : new Date(at.getTime() + 1000),
      })),
    );
    const all = (await listed()).map(({ id }) => id);
    expect(all).toHaveLength(5);

    const paged: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
      const res = await t.as(admin).get(auditPath(`?limit=2${query}`));
      expect(res.status).toBe(200);
      const items = res.body.items as ListedEvent[];
      paged.push(...items.map(({ id }) => id));
      sizes.push(items.length);
      cursor = res.body.nextCursor as string | null;
    } while (cursor !== null && sizes.length < 10);
    expect(paged).toEqual(all);
    expect(sizes).toEqual([2, 2, 1]);
  });

  it('rejects invalid parameters', async () => {
    expectProblem(await t.as(admin).get(auditPath('?limit=0')), 400, 'VALIDATION_ERROR');
    expectProblem(await t.as(admin).get(auditPath('?action=note.view')), 400, 'VALIDATION_ERROR');
    expectProblem(await t.as(admin).get(auditPath('?cursor=wrong')), 400, 'INVALID_CURSOR');
  });
});
