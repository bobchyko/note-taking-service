# Who can do what

The rules live in [src/authz/policy.ts](../src/authz/policy.ts), and [ADR 0009](adr/0009-authorization.md) explains why they are this way. This page is written by hand, so if it ever disagrees with the code, the code is right.

A request without a valid token gets 401 on every endpoint except registration, login, the health check and the API docs.

## Teams and members

An outsider is anyone who is not in the team, including members of other teams.

| Action              | Endpoint                                  | Outsider | Member | Admin |
| ------------------- | ----------------------------------------- | -------- | ------ | ----- |
| Create a team       | `POST /teams`                             | Yes      | Yes    | Yes   |
| List my own teams   | `GET /teams`                              | Yes      | Yes    | Yes   |
| View a team         | `GET /teams/{teamId}`                     | 404      | Yes    | Yes   |
| Rename a team       | `PATCH /teams/{teamId}`                   | 404      | 403    | Yes   |
| Delete a team       | `DELETE /teams/{teamId}`                  | 404      | 403    | Yes   |
| List members        | `GET /teams/{teamId}/members`             | 404      | Yes    | Yes   |
| Add a member        | `POST /teams/{teamId}/members`            | 404      | 403    | Yes   |
| Change a role       | `PATCH /teams/{teamId}/members/{userId}`  | 404      | 403    | Yes*  |
| Remove someone else | `DELETE /teams/{teamId}/members/{userId}` | 404      | 403    | Yes   |
| Leave               | `DELETE /teams/{teamId}/members/{userId}` | 404      | Yes    | Yes*  |
| Read the audit log  | `GET /teams/{teamId}/audit-events`        | 404      | 403    | Yes   |

\* Refused with 409 `LAST_ADMIN` when it would leave the team without an admin.

Creating a team makes you its admin. The first two rows do not depend on any existing team.

## Notes

Any member, whatever their role, can create notes and list or search the ones they can see. Outsiders get 404.

For one existing note (`/teams/{teamId}/notes/{noteId}`):

| Action                       | Outsider | Author | Other member, private | Admin, private | Other member, team | Admin, team |
| ---------------------------- | -------- | ------ | --------------------- | -------------- | ------------------ | ----------- |
| View (`GET`)                 | 404      | Yes    | 404                   | 404            | Yes                | Yes         |
| Edit title or body (`PATCH`) | 404      | Yes    | 404                   | 404            | 403                | Yes         |
| Change visibility (`PATCH`)  | 404      | Yes    | 404                   | 404            | 403                | 403         |
| Delete (`DELETE`)            | 404      | Yes    | 404                   | 404            | 403                | Yes         |

"Private" and "team" are the note's visibility. "Admin" means an admin who did not write the note. "Author" means an author who is still in the team.

- A `PATCH` that includes `visibility` needs permission to change visibility, even if it also changes the title or body.
- Lists and search leave out notes the caller cannot see. They do not report how many were left out.

## Earlier versions of a note

These are under `/teams/{teamId}/notes/{noteId}/versions`. On a **private note**, everyone but the author gets 404 for all of them. On a **team note**, it depends on what the note was at that version:

| Action                                 | Outsider | Author | Member, team version | Admin, team version | Member, private version | Admin, private version |
| -------------------------------------- | -------- | ------ | -------------------- | ------------------- | ----------------------- | ---------------------- |
| See it in the list (`GET`)             | 404      | Yes    | Yes                  | Yes                 | Left out                | Left out               |
| Read it (`GET /{version}`)             | 404      | Yes    | Yes                  | Yes                 | 404                     | 404                    |
| Restore it (`POST /{version}/restore`) | 404      | Yes    | 403                  | Yes                 | 403                     | 404                    |

- Sharing a note does not share its drafts. The team sees only versions from times when the note was shared ([ADR 0013](adr/0013-version-history.md)).
- Editing something out of a shared note does not hide it from the team: the earlier shared version is still there. Delete the note to remove it for good.
- Restoring never changes who can see the note. If the author restores a private draft while the note is shared, the team can read that text.
- Members get 403 for restoring any version, even one that does not exist, so the answer tells them nothing.

## The audit log

Every access to a note is recorded, and so are refused attempts on notes and requests from outside the team ([ADR 0012](adr/0012-audit-log.md) lists the exceptions). Team admins can read the log, but it must not become a way around private notes:

- Admins see events from the time a note was shared with the team, including the moments it was shared and un-shared.
- What happened while a note was private is stored but never shown to them, not even their own refused attempts. Only someone with direct access to the database can see it.
- The same goes for versions from when a note was private, even if it is shared now: admins do not see the author reading one, nor anyone's refused attempt.
- Requests by people outside the team are shown without saying which note they asked for.

## Why 404 and not 403

A 403 says "this exists, but not for you". For another team's data, or a teammate's private note, the existence is itself private. We use 403 only when the caller can already see the thing.

The order of checks protects this too. Membership is checked before the body is read, and a missing `If-Match` is reported only after the note is known to be visible.

## When access changes

- **Removed from a team:** access ends with the next request, because membership is read from the database every time.
- **Leaving:** team notes stay with the team. Private notes are kept, but nobody can open them unless the author rejoins.
- **Un-sharing a note:** the author sets it back to `private`. Teammates, admins included, then get 404. Anything they already read or copied is of course out of our hands.
- **Deleting a team:** everything in it is deleted for good.
