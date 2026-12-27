/**
 * Demo data for trying the service by hand. server.ts calls this at startup, but only when
 * SEED_DEMO_DATA=true.
 *
 * It is chosen to show every sharing rule: two teams, someone in both, and a private and a shared
 * note from more than one author. Tests create their own data and do not use this.
 */
import { inArray, sql } from 'drizzle-orm';
import type { Role, Visibility } from '../authz/policy.js';
import type { AppDeps } from '../deps.js';
import { hashPassword } from '../security/password.js';
import { insertNoteVersions } from './note-versions.js';
import { memberships, notes, teams, users } from './schema.js';

/** Shared by all demo accounts and published in the README, hence never seeded by default. */
export const DEMO_PASSWORD = 'demo-password-123';

const DEMO_USERS = [
  { email: 'alice@example.com', displayName: 'Alice' },
  { email: 'bob@example.com', displayName: 'Bob' },
  { email: 'carol@example.com', displayName: 'Carol' },
  { email: 'dave@example.com', displayName: 'Dave' },
] as const;

type DemoEmail = (typeof DEMO_USERS)[number]['email'];

interface DemoTeam {
  name: string;
  members: { email: DemoEmail; role: Role }[];
  /** Oldest first. */
  notes: { author: DemoEmail; visibility: Visibility; title: string; body: string }[];
}

const DEMO_TEAMS: DemoTeam[] = [
  {
    name: 'Team Red',
    members: [
      { email: 'alice@example.com', role: 'admin' },
      { email: 'bob@example.com', role: 'member' },
      { email: 'dave@example.com', role: 'member' },
    ],
    notes: [
      {
        author: 'alice@example.com',
        visibility: 'team',
        title: 'Red team handbook',
        body: 'Stand-up is at 09:30. Write down decisions here so everyone can find them.',
      },
      {
        author: 'alice@example.com',
        visibility: 'private',
        title: 'Hiring thoughts',
        body: 'Only Alice can read this. Bob and Dave get a 404.',
      },
      {
        author: 'bob@example.com',
        visibility: 'team',
        title: 'Release checklist',
        body: 'Run the tests, tag the version, tell support.',
      },
      {
        author: 'bob@example.com',
        visibility: 'private',
        title: 'Draft: retro feedback',
        body: 'Only Bob can read this. Alice gets a 404 even though she is the admin.',
      },
    ],
  },
  {
    name: 'Team Blue',
    members: [
      { email: 'carol@example.com', role: 'admin' },
      { email: 'dave@example.com', role: 'member' },
    ],
    notes: [
      {
        author: 'carol@example.com',
        visibility: 'team',
        title: 'Blue team roadmap',
        body: 'Q1: faster search. Q2: mobile. Nobody outside Team Blue can see this.',
      },
      {
        author: 'carol@example.com',
        visibility: 'private',
        title: 'Budget notes',
        body: 'Only Carol can read this.',
      },
      {
        author: 'dave@example.com',
        visibility: 'team',
        title: 'Customer interview summary',
        body: 'Three of five customers asked for better search.',
      },
    ],
  },
];

/** Identifies the seed's advisory lock. Any number works if nothing else in the app uses it. */
const SEED_LOCK_ID = 7_301_002;

const MINUTE_MS = 60_000;

/**
 * Creates the demo users, teams and notes, unless any demo account already exists.
 *
 * All of it or nothing: filling in only what is missing would bring back notes that someone
 * deleted while trying the service, every time the container restarts.
 */
export async function seedDemoData({ db, logger }: Pick<AppDeps, 'db' | 'logger'>): Promise<void> {
  // One transaction, so a crash halfway leaves nothing behind and the next start tries again.
  await db.transaction(async (tx) => {
    // Two instances starting together take turns, and the second then finds the first one's data.
    // This kind of lock is released when the transaction ends.
    await tx.execute(sql`select pg_advisory_xact_lock(${SEED_LOCK_ID})`);

    const existing = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        inArray(
          users.email,
          DEMO_USERS.map((user) => user.email),
        ),
      )
      .limit(1);
    if (existing.length > 0) {
      logger.info('A demo account already exists, so no demo data was added');
      return;
    }

    const userRows = await tx
      .insert(users)
      .values(
        // Hashed separately, so each account has its own salt as real ones do.
        await Promise.all(
          DEMO_USERS.map(async (user) => ({
            ...user,
            passwordHash: await hashPassword(DEMO_PASSWORD),
          })),
        ),
      )
      .returning({ id: users.id, email: users.email });
    const userIds = new Map(userRows.map((user) => [user.email, user.id]));
    const userId = (email: DemoEmail): string => {
      const id = userIds.get(email);
      if (id === undefined) throw new Error(`Demo user ${email} was not created`);
      return id;
    };

    const now = Date.now();
    for (const demo of DEMO_TEAMS) {
      const [team] = await tx.insert(teams).values({ name: demo.name }).returning({ id: teams.id });
      if (!team) throw new Error(`${demo.name} was not created`);

      await tx
        .insert(memberships)
        .values(
          demo.members.map(({ email, role }) => ({ teamId: team.id, userId: userId(email), role })),
        );
      const noteRows = await tx
        .insert(notes)
        .values(
          demo.notes.map(({ author, ...note }, index) => {
            // now() is fixed for a whole transaction, so the default would give every note the same
            // time and lists would show them in random order. Space them a minute apart instead.
            const createdAt = new Date(now - (demo.notes.length - index) * MINUTE_MS);
            return {
              ...note,
              teamId: team.id,
              authorId: userId(author),
              createdAt,
              updatedAt: createdAt,
            };
          }),
        )
        .returning();
      // Written directly, not through the API, so the history needs its first version from here.
      await insertNoteVersions(tx, noteRows);
    }
  });
}
