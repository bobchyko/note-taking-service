/**
 * Listing, paging and searching notes. The rule that matters most here: a list or search never
 * contains, counts or hints at a note the caller cannot open.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NoteListResponse } from '../../src/modules/notes/schemas.js';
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
let team: TestTeam;

beforeAll(async () => {
  t = await createTestApp();
  author = await createUser(t.db);
  member = await createUser(t.db);
  admin = await createUser(t.db);
});

// A new team per test, so that each one starts with an empty list.
beforeEach(async () => {
  team = await createTeam(t.db, { admins: [admin], members: [author, member] });
});

afterAll(() => t.close());

/** Lists notes as a user. URLSearchParams takes care of encoding characters such as `%`. */
async function list(
  user: TestUser,
  params: Record<string, string> = {},
): Promise<NoteListResponse> {
  const query = new URLSearchParams(params).toString();
  const res = await t.as(user).get(`/teams/${team.id}/notes?${query}`);
  expect(res.status).toBe(200);
  return res.body as NoteListResponse;
}

const titles = (page: NoteListResponse) => page.items.map((note) => note.title);

/** Follows `nextCursor` to the end and returns the pages. */
async function walk(user: TestUser, params: Record<string, string>): Promise<NoteListResponse[]> {
  const pages = [await list(user, params)];
  for (let next = pages[0]?.nextCursor; next; next = pages.at(-1)?.nextCursor) {
    // Stops a cursor bug from looping forever.
    if (pages.length > 50) throw new Error('Paging does not end');
    pages.push(await list(user, { ...params, cursor: next }));
  }
  return pages;
}

describe('listing', () => {
  it('is empty for a team without notes', async () => {
    expect(await list(author)).toEqual({ items: [], nextCursor: null });
  });

  it('returns own and shared notes, newest first, without private notes of others', async () => {
    const at = (day: number) => ({ createdAt: new Date(Date.UTC(2026, 0, day)) });
    await createNote(t.db, team, author, { title: 'private', ...at(1) });
    await createNote(t.db, team, author, { title: 'shared', visibility: 'team', ...at(2) });
    await createNote(t.db, team, member, { title: 'by member', ...at(3) });

    expect(titles(await list(author))).toEqual(['shared', 'private']);
    expect(titles(await list(member))).toEqual(['by member', 'shared']);
    // Admins get no exception.
    expect(titles(await list(admin))).toEqual(['shared']);
  });

  it('never includes notes of another team, even one the caller belongs to', async () => {
    const other = await createTeam(t.db, { members: [author] });
    await createNote(t.db, other, author, { visibility: 'team' });
    expect((await list(author)).items).toEqual([]);
  });

  it('returns notes in the same form as reading them one by one', async () => {
    const note = await createNote(t.db, team, author, { body: 'Full text' });
    const single = await t.as(author).get(`/teams/${team.id}/notes/${note.id}`);
    expect((await list(author)).items).toEqual([single.body]);
  });

  it('filters by visibility and author without widening access', async () => {
    await createNote(t.db, team, author, { title: 'private' });
    await createNote(t.db, team, author, { title: 'shared', visibility: 'team' });
    await createNote(t.db, team, member, { title: 'by member', visibility: 'team' });

    expect(titles(await list(author, { visibility: 'private' }))).toEqual(['private']);
    expect(titles(await list(member, { authorId: author.id }))).toEqual(['shared']);
    // Asking for exactly what is hidden finds nothing.
    expect(await list(admin, { visibility: 'private', authorId: author.id })).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

describe('paging', () => {
  it('returns every visible note exactly once, even with identical timestamps', async () => {
    // One shared timestamp leaves only the ID to order by. Hidden notes are mixed in to show that
    // they neither appear nor shorten a page.
    const createdAt = new Date('2026-01-15T09:30:00.123Z');
    const visible: string[] = [];
    for (let i = 0; i < 7; i++) {
      visible.push((await createNote(t.db, team, author, { visibility: 'team', createdAt })).id);
      await createNote(t.db, team, member, { createdAt });
    }

    const pages = await walk(author, { limit: '3' });
    expect(pages.map((page) => page.items.length)).toEqual([3, 3, 1]);
    const ids = pages.flatMap((page) => page.items.map((note) => note.id));
    expect(ids).toEqual(visible.sort().reverse());
  });

  it('returns every note exactly once with the timestamps the database assigns', async () => {
    // Would fail if created_at kept microseconds that the cursor cannot represent.
    const created = [];
    for (let i = 0; i < 6; i++) created.push((await createNote(t.db, team, author)).id);
    const ids = (await walk(author, { limit: '1' })).flatMap((p) => p.items.map((n) => n.id));
    expect(ids.sort()).toEqual(created.sort());
  });

  it('has no next page when the last page is exactly full', async () => {
    await createNote(t.db, team, author);
    await createNote(t.db, team, author);
    expect((await list(author, { limit: '2' })).nextCursor).toBeNull();
  });

  it('is not disturbed by notes created or deleted between pages', async () => {
    const at = (day: number) => ({ createdAt: new Date(Date.UTC(2026, 0, day)) });
    await createNote(t.db, team, author, { title: 'one', ...at(1) });
    await createNote(t.db, team, author, { title: 'two', ...at(2) });
    const newest = await createNote(t.db, team, author, { title: 'three', ...at(3) });

    const first = await list(author, { limit: '1' });
    expect(titles(first)).toEqual(['three']);
    // Deletes the very note the cursor points at.
    await t.as(author).delete(`/teams/${team.id}/notes/${newest.id}`);
    await createNote(t.db, team, author, { title: 'four', ...at(4) });

    const second = await list(author, { limit: '5', cursor: first.nextCursor ?? '' });
    expect(titles(second)).toEqual(['two', 'one']);
  });

  it('applies the visibility rule to a cursor taken from another user', async () => {
    const at = (day: number) => ({ createdAt: new Date(Date.UTC(2026, 0, day)) });
    await createNote(t.db, team, author, { title: 'hidden', ...at(1) });
    await createNote(t.db, team, author, { title: 'shared', visibility: 'team', ...at(2) });
    const cursor = (await list(author, { limit: '1' })).nextCursor ?? '';
    expect(titles(await list(admin, { cursor }))).toEqual([]);
  });

  it('returns 20 notes by default', async () => {
    for (let i = 0; i < 21; i++) await createNote(t.db, team, author);
    const page = await list(author);
    expect(page.items).toHaveLength(20);
    expect(page.nextCursor).not.toBeNull();
  });
});

describe('searching', () => {
  it('finds text in the title or body, ignoring case, in visible notes only', async () => {
    await createNote(t.db, team, author, { title: 'The ROADMAP', visibility: 'team' });
    await createNote(t.db, team, author, { title: 'b', body: 'our roadmap', visibility: 'team' });
    await createNote(t.db, team, author, { title: 'Secret roadmap' });
    await createNote(t.db, team, author, { title: 'Lunch', visibility: 'team' });

    expect(titles(await list(member, { q: 'RoadMap' })).sort()).toEqual(['The ROADMAP', 'b']);
    expect(titles(await list(admin, { q: 'secret' }))).toEqual([]);
    expect(titles(await list(author, { q: 'secret' }))).toEqual(['Secret roadmap']);
  });

  it.each([
    ['%', '100% done', '100 done'],
    ['_', 'snake_case', 'snake case'],
    ['\\', 'C:\\temp', 'C:/temp'],
    ['0% d', '100% done', '100 percent done'],
  ])('treats %s as plain text', async (q, match, other) => {
    await createNote(t.db, team, author, { title: match });
    await createNote(t.db, team, author, { title: other });
    expect(titles(await list(author, { q }))).toEqual([match]);
  });

  it('can be paged', async () => {
    for (let i = 0; i < 3; i++) await createNote(t.db, team, author, { title: 'match' });
    await createNote(t.db, team, author, { title: 'other' });
    const pages = await walk(author, { q: 'match', limit: '2' });
    expect(pages.map((page) => page.items.length)).toEqual([2, 1]);
  });
});

describe('invalid queries', () => {
  it.each([
    'limit=0',
    'limit=101',
    'limit=1.5',
    'limit=many',
    'q=',
    'q=a&q=b',
    'visibility=public',
    'authorId=me',
    'page=2',
  ])('rejects ?%s', async (query) => {
    const res = await t.as(author).get(`/teams/${team.id}/notes?${query}`);
    expectProblem(res, 400, 'VALIDATION_ERROR');
  });

  it.each(['', 'nonsense', Buffer.from(`["yesterday","${randomUUID()}"]`).toString('base64url')])(
    'rejects the cursor "%s"',
    async (cursor) => {
      const res = await t.as(author).get(`/teams/${team.id}/notes?cursor=${cursor}`);
      expectProblem(res, 400, 'INVALID_CURSOR');
    },
  );
});
