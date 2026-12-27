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
import type { AuditAction, AuditOutcome, NoteField } from '../audit/log.js';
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

/**
 * Every version of every note, the current one included (ADR 0013). Rows are only added, and only
 * through src/db/note-versions.ts, in the transaction that creates or changes the note.
 *
 * Do not return a row without asking `canViewNoteVersion` in src/authz/policy.ts or using its SQL
 * form: this table holds what a shared note said while it was still private.
 */
export const noteVersions = pgTable(
  'note_versions',
  {
    /** Deleting a note deletes its history too, so "delete" really removes the text. */
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    /** Who could see the note at this version. Decides who may read this row later. */
    visibility: text('visibility').$type<Visibility>().notNull(),
    /** Who made this version: the author, or an admin who edited a shared note. */
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    /** Always copied from `notes.updated_at`, so a note and its latest version agree. */
    createdAt: timestamptz('created_at').notNull(),
  },
  (table) => [
    // Also serves the list: one note's versions, read backwards for "newest first".
    primaryKey({ name: 'note_versions_pkey', columns: [table.noteId, table.version] }),
    check('note_versions_visibility_valid', sql`${table.visibility} in ('private', 'team')`),
    check('note_versions_version_positive', sql`${table.version} >= 1`),
  ],
);

/**
 * Who did what to which note, or tried to (ADR 0012). Rows are only ever added: a trigger from
 * migration 0002 rejects UPDATE, DELETE and TRUNCATE. Drizzle cannot describe triggers, so this
 * file does not show it.
 *
 * Never add a column for titles, bodies, search text or tokens. This table outlives the notes, so
 * such a copy would survive the deletion of the original.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // No foreign keys on the IDs below. A cascade would erase the history together with the note or
    // team, and any other rule would stop those from being deleted.
    teamId: uuid('team_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    /** Not limited by a constraint, so that a new kind of event needs no migration. */
    action: text('action').$type<AuditAction>().notNull(),
    outcome: text('outcome').$type<AuditOutcome>().notNull(),
    /** Null for events that are not about one note, such as a list. */
    noteId: uuid('note_id'),
    /** For lists: the returned notes that were shared with the team. Private ones are left out. */
    noteIds: uuid('note_ids').array(),
    /** Who could see the note at the time. Decides whether team admins may see this event. */
    noteVisibility: text('note_visibility').$type<Visibility>(),
    /** For edits: the names of the fields, never their values. */
    changedFields: text('changed_fields').array().$type<NoteField[]>(),
    /**
     * `clock_timestamp()` is the time of the insert. `now()` would be the start of the transaction,
     * and an edit that waited for a lock would then seem older than the edit it waited for.
     */
    createdAt: timestamptz('created_at')
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (table) => [
    // Same form as notes_team_created_idx, for the same kind of paged query.
    index('audit_events_team_created_idx').on(
      table.teamId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    check('audit_events_outcome_valid', sql`${table.outcome} in ('allowed', 'denied')`),
    check('audit_events_visibility_valid', sql`${table.noteVisibility} in ('private', 'team')`),
    // An event about a note without a visibility could not be filtered safely, so it cannot exist.
    check(
      'audit_events_note_has_visibility',
      sql`(${table.noteId} is null) = (${table.noteVisibility} is null)`,
    ),
  ],
);
