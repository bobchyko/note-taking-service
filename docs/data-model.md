# Data model

The schema is defined in [src/db/schema.ts](../src/db/schema.ts), and the SQL it generates is in [drizzle/](../drizzle). [ADR 0005](adr/0005-schema-and-sharing.md) explains the design.

```mermaid
erDiagram
  users ||--o{ sessions : "logs in with"
  users ||--o{ memberships : has
  teams ||--o{ memberships : has
  teams ||--o{ notes : owns
  users ||--o{ notes : writes
  notes ||--|{ note_versions : "has history"
  users ||--o{ note_versions : makes

  users {
    uuid id PK
    text email UK
    text display_name
    text password_hash
    timestamptz created_at
  }
  sessions {
    text token_hash PK
    uuid user_id FK
    timestamptz expires_at
    timestamptz created_at
  }
  teams {
    uuid id PK
    text name
    timestamptz created_at
    timestamptz updated_at
  }
  memberships {
    uuid team_id PK, FK
    uuid user_id PK, FK
    text role
    timestamptz created_at
  }
  notes {
    uuid id PK
    uuid team_id FK
    uuid author_id FK
    text title
    text body
    text visibility
    integer version
    timestamptz created_at
    timestamptz updated_at
  }
  note_versions {
    uuid note_id PK, FK
    integer version PK
    text title
    text body
    text visibility
    uuid created_by FK
    timestamptz created_at
  }
  audit_events {
    uuid id PK
    uuid team_id
    uuid actor_id
    text action
    text outcome
    uuid note_id
    uuid_array note_ids
    text note_visibility
    text_array changed_fields
    timestamptz created_at
  }
```

`note_versions` holds every version of every note, including the current one, which is therefore stored twice. Each row is written in the same transaction as the change to the note. For notes that existed before this table did, the migration stored their version at that time, credited to whoever last changed the note according to the audit log, or else to the author. Their earlier versions are unknown. [ADR 0013](adr/0013-version-history.md) explains who may see which version.

`audit_events` stands alone on purpose. Its IDs are not foreign keys, so events outlive the notes and teams they mention. [ADR 0012](adr/0012-audit-log.md) explains the table.

## Rules the database enforces

| Table           | Rule                                                                                   |
| --------------- | -------------------------------------------------------------------------------------- |
| `users`         | Emails are unique, and must be lower-case, so uniqueness ignores capitals              |
| `sessions`      | The key is a hash of the token. The token itself is never stored                       |
| `memberships`   | One row per person and team. The role is `admin` or `member`                           |
| `notes`         | Visibility is `private` or `team`, `private` by default. The version is at least 1     |
| `note_versions` | One row per note and version number. Visibility and version as for `notes`             |
| `audit_events`  | Rows cannot be changed or deleted. An event about a note always records its visibility |

One rule cannot be a simple constraint: a team keeps at least one admin. The code checks it in a transaction that locks the team row.

## What gets deleted with what

- **Deleting a team** deletes its memberships and all its notes, private ones included.
- **Deleting a note** deletes all its versions.
- **Leaving a team** deletes only the membership. A note points at its author's user account, not at their membership, so the note stays.
- **Deleting a user** would delete their sessions and memberships, but Postgres refuses while they still have notes, or versions they made of someone else's. The API has no account deletion, and whoever adds it must first decide what happens to those notes.
- **Audit events** are never deleted with anything. A trigger rejects `UPDATE`, `DELETE` and `TRUNCATE`, although the owner of the table could remove the trigger.

## Indexes

| Index                                              | Serves                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| `notes (team_id, created_at desc, id desc)`        | Listing a team's notes, newest first, one page at a time         |
| `note_versions (note_id, version)`                 | Reading one version, and listing them newest first (primary key) |
| `memberships (team_id, user_id)`                   | The membership check on every team request (primary key)         |
| `memberships (user_id)`                            | Listing the teams someone belongs to                             |
| `sessions (token_hash)`                            | The login check on every request (primary key)                   |
| `sessions (user_id)`                               | Clearing a person's expired sessions when they log in            |
| `audit_events (team_id, created_at desc, id desc)` | Reading a team's audit log, one page at a time                   |

Text search has no index of its own. It scans the notes of one team, which is reasonable for small teams and is the first thing to change if they grow.

## Details worth knowing

- **Timestamps hold milliseconds.** Postgres can store microseconds but JavaScript dates cannot. The lost digits would make paging skip or repeat notes.
- **IDs are random UUIDs**, so they reveal neither how many notes exist nor their order.
- **Migrations** run at startup. [development.md](development.md#changing-the-database-schema) shows how to add one.
