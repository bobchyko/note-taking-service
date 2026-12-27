# ADR 0012: Record every note access in an append-only log

**Status:** accepted. **Close call:** yes, on refusing requests when the log cannot be written.

## Decision

The table `audit_events` records who viewed, listed, created, changed, shared, un-shared or deleted a note, and who was refused.

- **What an event holds:** the team, the user, the action, `allowed` or `denied`, the note's ID, its visibility at the time, the names of changed fields, and the time. It never holds titles, bodies, search text or tokens.
- **Changes** are recorded in the same transaction as the change, so there is never one without the other.
- **Reads** are recorded before the response is sent. A list returns whole notes, so it counts as reading: one event per request, with the IDs of the returned notes that were shared with the team.
- **Refusals** are recorded after the failed transaction has been rolled back. They cover 403s on notes, 404s for notes that exist but are hidden, and people outside the team using any of its URLs. IDs that do not exist are not recorded.
- **If an event cannot be written, the request fails** with a 500.
- **Append-only:** a database trigger rejects `UPDATE`, `DELETE` and `TRUNCATE`. The table has no foreign keys, so events outlive the note and the team.

**Admins read the log** at `GET /teams/{teamId}/audit-events`, but only events that do not reveal a private note. The query filters on the visibility recorded with each event. Sharing and un-sharing a note both count as visible. Anything done while the note was private is stored but never returned, including an admin's own refused attempt. Only someone with direct access to the database can see those events.

**Version history** adds three actions, for listing, viewing and restoring versions. A version from when the note was private counts as private even if the note is shared now, so admins do not see events about it ([ADR 0013](0013-version-history.md)).

## Main reason

When notes are shared, "who has seen this?" is a fair question, and it cannot be answered afterwards unless it was recorded at the time.

## Strongest alternative

**Writing events to the application log.** It is simpler, faster and easy to send elsewhere. It lost because a log line cannot be part of the transaction: a crash could leave a change without a record, or a record of a change that was undone.

Letting requests through when the log fails was the other option. It keeps the service available, but then the log is incomplete exactly when something is wrong.

## Cost we accept

- **Every read now writes.** If the table cannot be written, for example because the disk is full, nobody can read notes either.
- **The table only grows.** There is no retention rule, and the trigger blocks a simple clean-up. Anyone who is logged in and knows a team's ID can add refused attempts, and nothing limits how many.
- **The trigger is not protection against the owner of the table.** The app connects as that owner, so anyone with its database password could drop the trigger. Real protection needs a separate database role that may only insert, or sending events to another system.
- **Refusals can be lost** if the process or database fails between the rollback and the insert. The request then fails too, so no access goes unrecorded.
- **A refusal takes slightly longer than a true "not found"**, because it is written down. The responses are the same, but precise timing could suggest that a note or team exists. The caller would have to know its random ID already. If the log cannot be written, the difference is plain: a 500 instead of a 404.
- **Lists give a small hint.** An admin who sees that someone's full page held 18 shared notes may guess that it also held 2 private ones. The log shows neither the page size nor the filters, so this stays a guess.
- **A combined edit is one event.** If the author un-shares a note and changes its text in one request, admins see that both fields changed.

## Not included

- Logins, membership changes and team changes. Deleting a team deletes its notes without an event for each, and its log can then be read only in the database.
- Reading the audit log itself, and refused attempts to read it by members.
- Another team's note ID used under your own team's URL. That team has no such note, so it counts as an ID that does not exist.
- Someone who is removed from the team while their change to the team or its members is waiting. They get a 404 without an event. The same case on a note is recorded.
- Demo data, which is inserted directly.

## Revisit when

Someone must be able to rely on the log against an administrator of the database, it needs a retention period, or writing on every read becomes too slow.
