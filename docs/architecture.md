# Architecture

One Node process and one Postgres database. There is no cache, queue or other service.

```mermaid
flowchart LR
  client[Client] -->|HTTP and JSON| app[Express app]
  app --> pg[(Postgres)]
```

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

Take `PATCH /api/v1/teams/{teamId}/notes/{noteId}`:

1. **Shared middleware** logs the request, without the token or the query string, and sets security headers.
2. **`requireAuth`** hashes the bearer token and looks up a live session. None: 401.
3. **`requireMembership`** rejects malformed IDs with 400, then loads the caller's role in the team. Not a member: 404.
4. **The body** is parsed and validated only now, so outsiders learn nothing from validation errors. Invalid: 400.
5. **The service** opens a transaction and locks the note. It asks the policy (404 or 403), then compares the version (428 or 412).
6. **The repository** writes the change and the new version, an audit event is added, and the transaction commits. A refusal in step 5 is recorded after the rollback.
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
