/** The demo data promised in the README, and that seeding is safe to repeat on every start. */
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memberships, notes, teams, users } from '../../src/db/schema.js';
import { DEMO_PASSWORD, seedDemoData } from '../../src/db/seed.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { createUser } from '../helpers/factories.js';

let t: TestApp;

// A database per test, because each one needs to start without demo data.
beforeEach(async () => {
  t = await createTestApp();
});

afterEach(() => t.close());

const countRows = async () => ({
  users: await t.db.$count(users),
  teams: await t.db.$count(teams),
  memberships: await t.db.$count(memberships),
  notes: await t.db.$count(notes),
});

const SEEDED = { users: 4, teams: 2, memberships: 5, notes: 7 };

describe('seedDemoData', () => {
  it('creates the documented accounts, roles and teams', async () => {
    await seedDemoData(t.deps);

    const rows = await t.db
      .select({ email: users.email, team: teams.name, role: memberships.role })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .innerJoin(teams, eq(teams.id, memberships.teamId))
      .orderBy(users.email, teams.name);
    expect(rows).toEqual([
      { email: 'alice@example.com', team: 'Team Red', role: 'admin' },
      { email: 'bob@example.com', team: 'Team Red', role: 'member' },
      { email: 'carol@example.com', team: 'Team Blue', role: 'admin' },
      { email: 'dave@example.com', team: 'Team Blue', role: 'member' },
      { email: 'dave@example.com', team: 'Team Red', role: 'member' },
    ]);
  });

  it('lets every demo account log in with the documented password', async () => {
    expect(DEMO_PASSWORD).toBe('demo-password-123');
    await seedDemoData(t.deps);
    for (const name of ['alice', 'bob', 'carol', 'dave']) {
      const res = await t.anonymous.post('/auth/login', {
        email: `${name}@example.com`,
        password: 'demo-password-123',
      });
      expect(res.status).toBe(200);
    }
  });

  it('puts private and shared notes in each team, written by its members', async () => {
    await seedDemoData(t.deps);
    const rows = await t.db
      .select({ team: teams.name, visibility: notes.visibility, createdAt: notes.createdAt })
      .from(notes)
      .innerJoin(teams, eq(teams.id, notes.teamId))
      // Drops any note whose author is not in its team, which the count below would reveal.
      .innerJoin(
        memberships,
        // Both columns: Dave is in two teams, and must be a member of this one.
        sql`${memberships.teamId} = ${notes.teamId} and ${memberships.userId} = ${notes.authorId}`,
      );
    expect(rows).toHaveLength(SEEDED.notes);
    for (const team of ['Team Red', 'Team Blue']) {
      const own = rows.filter((row) => row.team === team);
      expect(new Set(own.map((row) => row.visibility))).toEqual(new Set(['private', 'team']));
      // Distinct times give lists a stable, sensible order.
      expect(new Set(own.map((row) => row.createdAt.getTime())).size).toBe(own.length);
    }
  });

  it('creates no duplicates when run again', async () => {
    await seedDemoData(t.deps);
    expect(await countRows()).toEqual(SEEDED);
    await seedDemoData(t.deps);
    expect(await countRows()).toEqual(SEEDED);
  });

  it('creates no duplicates when two instances start together', async () => {
    await Promise.all([seedDemoData(t.deps), seedDemoData(t.deps)]);
    expect(await countRows()).toEqual(SEEDED);
  });

  it('does not bring back data that was deleted after seeding', async () => {
    await seedDemoData(t.deps);
    await t.db.delete(teams).where(eq(teams.name, 'Team Red'));
    await seedDemoData(t.deps);
    expect(await countRows()).toEqual({ users: 4, teams: 1, memberships: 2, notes: 3 });
  });

  it('leaves a database alone where someone registered a demo address themselves', async () => {
    await createUser(t.db, { email: 'bob@example.com' });
    await seedDemoData(t.deps);
    expect(await countRows()).toEqual({ users: 1, teams: 0, memberships: 0, notes: 0 });
  });
});
