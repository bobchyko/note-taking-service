# Architecture

The whole service on one page, with three pictures. For the reasons behind it, read the [decisions on one page](decisions.md).

## The system

One Node process and one Postgres database. There is no cache, queue or other service. Every request for a team's data passes the same three checks before it can read or change anything.

```mermaid
flowchart LR
  client["Client<br/>Swagger UI, curl or an app"]

  subgraph app["Express app"]
    direction LR
    login["Login check<br/>who are you?"]
    member["Membership check<br/>are you in this team?"]
    policy["Permission rules<br/>may you do this?"]
    modules["Teams, members, notes,<br/>versions, audit log"]
    login --> member --> policy --> modules
  end

  subgraph pg["Postgres"]
    data[("Users, sessions, teams,<br/>notes and versions")]
    audit[("Audit log<br/>append-only")]
  end

  client -->|"HTTP and JSON"| login
  modules --> data
  modules --> audit
```

The checks read the database too: sessions for the first, and the caller's role for the second. For an existing note, the third needs to know who wrote it and whether it is shared, so the note is loaded first. Requests that are not about a particular team, such as logging in, skip the ones that do not apply.

## Who can open or edit a note

```mermaid
flowchart LR
  team("In the team that<br/>owns the note?") -->|yes| author("Wrote the note?")
  author -->|no| shared("Shared with<br/>the team?")
  shared -->|yes| admin("Team admin?")

  team -->|no| hidden["404: looks as if it<br/>does not exist"]
  shared -->|"no, even for admins"| hidden
  author -->|yes| all["Read, edit,<br/>share, delete"]
  admin -->|yes| most["Read, edit,<br/>delete"]
  admin -->|no| read["Read only"]

  classDef no fill:#fde2e1,stroke:#c0392b,color:#1f1f1f
  classDef yes fill:#dff3e4,stroke:#2e8b57,color:#1f1f1f
  class hidden no
  class all,most,read yes
```

This is for someone who is logged in; anyone else gets a 401. If they can see a note but may not do something to it, they get a 403.

[Who can do what](authorization.md) has the full table, including teams, members and earlier versions.

## Where things live

| Path                  | What it does                                                                          |
| --------------------- | ------------------------------------------------------------------------------------- |
| `src/server.ts`       | Starts everything: configuration, migrations, optional demo data, listening, shutdown |
| `src/app.ts`          | Builds the Express app. Does no I/O, so tests can use it directly                     |
| `src/config.ts`       | Reads and validates environment variables, once                                       |
| `src/authz/policy.ts` | Every permission rule, as pure functions                                              |
| `src/audit/log.ts`    | Writes the audit log, inside the requests it describes                                |
| `src/http/`           | Shared HTTP code: login and membership checks, validation, errors, cursors, ETags     |
| `src/security/`       | Password hashing, and token creation and hashing                                      |
| `src/db/`             | Schema, connection pool, migrations at startup, demo data, writing note versions      |
| `src/modules/`        | One folder per feature: `auth`, `teams`, `members`, `notes`, `audit`                  |
| `drizzle/`            | SQL migrations, generated except for the audit log's trigger and one data copy        |
| `test/`               | Unit, integration and smoke tests, and their helpers                                  |

Each module has the same five files:

- `routes.ts` turns HTTP into function calls and back.
- `schemas.ts` holds the Zod schemas for requests and responses.
- `service.ts` holds the business rules, permission checks and transactions.
- `repository.ts` holds the database queries.
- `openapi.ts` describes the endpoints for the API docs.

The `notes` module has one more, `version-service.ts`, for the version history.

## What happens to a request

Take an edit, `PATCH /api/v1/teams/{teamId}/notes/{noteId}`. This is what happens when it succeeds:

```mermaid
sequenceDiagram
  actor Bob
  participant App as Express app
  participant DB as Postgres

  Bob->>App: PATCH note, If-Match: "2"
  App->>DB: Find the session for this token
  App->>DB: Find Bob's role in the team
  App->>App: Validate the body

  rect rgba(100, 150, 220, 0.15)
    Note over App,DB: One transaction: all of it is saved, or none of it
    App->>DB: Lock the note and read it
    App->>DB: Read Bob's role again
    App->>App: May Bob edit it? Is it still version 2?
    App->>DB: Save the note as version 3
    App->>DB: Add version 3 to the history
    App->>DB: Add an audit event
  end

  App-->>Bob: 200, ETag: "3"
```

If someone else edits the note at the same moment, their request waits at the lock. It then finds version 3 where it expected version 2, and gets a 412 instead of overwriting Bob's change.

Step by step, with what can go wrong:

1. **Shared middleware** logs the request, without the token or the query string, and sets security headers.
2. **`requireAuth`** hashes the bearer token and looks up a live session. None: 401.
3. **`requireMembership`** rejects malformed IDs with 400, then loads the caller's role in the team. Not a member: 404.
4. **The body** is parsed and validated only now, so outsiders learn nothing from validation errors. Invalid: 400.
5. **The service** opens a transaction, locks the note and reads the caller's role again. It asks the policy (404 or 403), then compares the version (428 or 412).
6. **The repository** writes the change and the new version, an audit event is added, and the transaction commits. If the policy refuses in step 5, that is recorded after the rollback. A version conflict is not recorded.
7. The response carries the note and its new `ETag`.

Any code can throw a `ProblemError`. One error handler turns it into the response, so handlers need no `try`/`catch`. Unexpected errors are logged, and the client sees only a generic 500.

## Where correctness comes from

- **Isolation between teams:** the membership check on every team route, and a team filter in every note query. These are two separate layers. Row-level security in Postgres would be a third, and is on the list of [what we would change](../README.md#what-we-would-change-add-or-stop-doing-with-more-time).
- **Privacy inside a team:** one visibility rule, written as a function for single notes and as SQL for lists and search. A second pair builds on it for [earlier versions](adr/0013-version-history.md).
- **Races:** row locks. The team row is locked for "a team keeps an admin", and the note row for edits and deletes.
- **Valid data:** database constraints back up the checks in code.

## Running more than one instance

Sessions and data are in Postgres, and migrations take a lock, so several instances can share one database. The exception is rate limiting, which counts in each process's memory and would need a shared store.

## Related decisions

[Framework](adr/0003-framework-express.md), [storage](adr/0004-storage-postgres.md), [endpoints](adr/0006-api-endpoints.md), [authorization](adr/0009-authorization.md).
