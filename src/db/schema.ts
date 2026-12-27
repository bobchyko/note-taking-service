/**
 * Database schema: the single definition of every table, from which drizzle-kit generates the SQL
 * migrations in drizzle/ (`npm run db:generate`). See ADR 0005 for the design.
 *
 * Rules that must always hold (valid roles, unique emails, no orphaned rows) are database
 * constraints as well as application checks, so a bug or a race cannot store bad data.
 */
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Role, Visibility } from '../authz/policy.js';

/**
 * A timestamp with time zone, stored to the millisecond.
 *
 * Postgres keeps microseconds by default but a JavaScript Date only holds milliseconds. Notes are
 * paged by `created_at`, so a value that lost precision on its way through JavaScript would make
 * the next page skip or repeat rows.
 */
const timestamptz = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

const createdAt = () => timestamptz('created_at').notNull().defaultNow();

/** Set by the database on insert, and by Drizzle's `$onUpdate` hook on every `db.update()`. */
const updatedAt = () =>
  timestamptz('updated_at')
    .notNull()
    .defaultNow()
    // The database clock, not the app server's, so it can never fall before `created_at`.
    .$onUpdate(() => sql`now()`);

/** People who can log in. A user exists independently of any team. */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Stored lower-cased, so the unique constraint ignores case. */
    email: text('email').notNull().unique('users_email_unique'),
    displayName: text('display_name').notNull(),
    /** Self-describing scrypt string from src/security/password.ts. Never returned by the API. */
    passwordHash: text('password_hash').notNull(),
    createdAt: createdAt(),
  },
  (table) => [check('users_email_lowercase', sql`${table.email} = lower(${table.email})`)],
);

/** One row per login (ADR 0008). Deleting the row revokes the token immediately. */
export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 of the token, so a leaked database does not contain usable tokens. */
    tokenHash: text('token_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('sessions_user_id_idx').on(table.userId)],
);

/** The tenant boundary: every note belongs to exactly one team. */
export const teams = pgTable('teams', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Who belongs to which team, and in what role. */
export const memberships = pgTable(
  'memberships',
  {
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<Role>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    // Also serves lookups by team, because team_id is its first column.
    primaryKey({ name: 'memberships_pkey', columns: [table.teamId, table.userId] }),
    // For "which teams am I in?", which the primary key cannot serve.
    index('memberships_user_id_idx').on(table.userId),
    check('memberships_role_valid', sql`${table.role} in ('admin', 'member')`),
  ],
);

/** Notes. Private ones are visible to their author only; team ones to every member (ADR 0005). */
export const notes = pgTable(
  'notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    /**
     * References the user, not the membership, so a note survives its author leaving the team.
     * There is no cascade: removing a user who still has notes must be a deliberate decision.
     */
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    visibility: text('visibility').$type<Visibility>().notNull().default('private'),
    /** Goes up by one on every update. Sent as the ETag to detect conflicting edits (ADR 0010). */
    version: integer('version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // Matches the list query's filter and sort order, so a page is read straight from the index.
    // `nullsFirst` is what a plain ORDER BY ... DESC means in Postgres. Drizzle's default is the
    // opposite, and Postgres would then sort instead of using the index, even without any nulls.
    index('notes_team_created_idx').on(
      table.teamId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    check('notes_visibility_valid', sql`${table.visibility} in ('private', 'team')`),
    check('notes_version_positive', sql`${table.version} >= 1`),
  ],
);
