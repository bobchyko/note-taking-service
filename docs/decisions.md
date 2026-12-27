# Decisions on one page

The requirement left most choices open. These are the six we had to make, plus one that deserves its own explanation. Each links to a fuller record with the costs and when to revisit.

| Choice    | We chose                                                       | Main reason                                            | Runner-up                      | Close? |
| --------- | -------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------ | ------ |
| Language  | [TypeScript on Node 24](adr/0002-language-typescript.md)       | We know it best                                        | Go                             | No     |
| Framework | [Express 5 with Zod](adr/0003-framework-express.md)            | Almost any reviewer can read it                        | Fastify                        | Yes    |
| Storage   | [Postgres with Drizzle](adr/0004-storage-postgres.md)          | Closest to how a multi-team service really runs        | SQLite                         | Yes    |
| Schema    | [One visibility flag per note](adr/0005-schema-and-sharing.md) | One rule decides who sees a note                       | A grants table                 | Yes    |
| Endpoints | [REST, nested under the team](adr/0006-api-endpoints.md)       | The team check is hard to forget                       | Flat `/notes` routes           | No     |
| Scope     | [Capture, share, and make both trustworthy](adr/0007-scope.md) | A small service whose privacy holds beats a larger one | Version history from the start | Yes    |

## Login: random tokens instead of JWTs

Logging in returns a random token. The database keeps a hash of it, and logging out deletes that row. [ADR 0008](adr/0008-authentication.md) has the details.

- **Why not JWT:** its benefit is checking who someone is without a database lookup. We already read the database on every request to check team membership, so it would save nothing.
- **What JWT would add:** a signing key to protect and rotate, and a logout that does not really log out, because a JWT stays valid until it expires. Team roles stored inside one would let a removed member keep access until then.
- **The usual fix:** short-lived JWTs plus stored refresh tokens. That brings the table back, with more code.
- **What our choice costs:** one small indexed lookup per request, and some reviewers know JWT better.
- **What it does not do:** it is not the reason that removing someone from a team works at once. Checking membership on every request does that.
- **When we would switch:** if we split into several services that each verify users, or adopt an identity provider such as Auth0 or Okta.

## Supporting decisions

- [ADR 0001](adr/0001-record-decisions.md): how we record decisions.
- [ADR 0009](adr/0009-authorization.md): who can do what, and why outsiders always get a 404.
- [ADR 0010](adr/0010-concurrent-edits.md): stale edits are rejected, not merged or overwritten.
- [ADR 0011](adr/0011-testing.md): tests run against a real Postgres.
- [ADR 0012](adr/0012-audit-log.md): every note access is recorded, and a request that cannot be recorded fails.
- [ADR 0013](adr/0013-version-history.md): every version of a note is kept, and sharing a note does not share its private drafts.

## Build log

Choices that were reopened, surprising or took notable effort. Nobody timed them, so this lists what happened, not how long it took.

**Questioned before building**

- **Express or Fastify.** The first proposal was Fastify. It was questioned as the less familiar of the two, and we chose Express.
- **Random tokens or JWTs.** The choice was questioned, kept, and written down in the section above.

**Took the most care while building**

- **A role can be out of date by the time it is used.** The membership check runs first, but a request may then wait for a lock while someone demotes or removes the caller. Every change to a team, its members or an existing note therefore reads the role again once it holds the lock. It costs one more query per change. For notes a small gap remains: a change that has already passed this check still finishes ([ADR 0009](adr/0009-authorization.md)).
- **Proving the races.** Tests hold a lock until Postgres reports that the other requests are waiting for it, then let go. The first version for teams was unreliable, because Postgres caches its activity view within a transaction; it now polls from a separate connection. With the team lock taken out, four of the five team race tests failed, as they should. The fifth, adding one person twice, is protected by the primary key.
- **Checking that the isolation tests can fail.** We put ten deliberate bugs into a copy of the code, such as a list that ignores visibility. Each was caught by at least one test. Only one test noticed a missing team filter when reading or changing a single note: it uses someone who belongs to both teams.

**Departed from the plan, or filled a gap in it**

- **Adding a member checks for the admin role before looking up the email.** The planned order would have let any member test which addresses are registered.
- **The visibility rule is written twice**, in code for single notes and in SQL for lists and search. Filtering in SQL keeps hidden notes from affecting pages and cursors. Comments on both sides say to keep them in step.
- **Demo data is all or nothing.** Filling in only what is missing would bring back notes that a reviewer had deleted, on every restart.
- **Logging in deletes that person's expired sessions**, so the table does not need a scheduled cleanup.
- **Finished successful logins do not count towards the rate limit**, so an office behind one address can log in. After too many failures, even the right password has to wait.

**Found when putting the parts together**

- The README planned to add a check that every team route is in the isolation tests. The tests already had one, so the text now says so.
