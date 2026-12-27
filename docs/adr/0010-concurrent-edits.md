# ADR 0010: Reject stale edits with ETag and If-Match

**Status:** accepted. **Close call:** no.

## Decision

Every note has a `version` that goes up by one with each edit. Reading a note returns it as an `ETag` header, such as `"3"`. An edit must send that value back in `If-Match`:

- It matches: the edit is saved and the version goes up.
- It does not match: `412`, and nothing changes. The client reads the note again and reapplies the edit.
- It is missing, or is `*`: `428`.

The note row is locked while the version is compared and written, so of two simultaneous edits to one version exactly one succeeds.

The version check runs last, after the 404 and 403 checks. Reporting a missing header any earlier would reveal that a hidden note exists.

## Main reason

Notes are shared and more than one person can edit them. Without this check the second save silently erases the first, and nobody finds out.

## Strongest alternative

**Last write wins.** It is simpler for clients and common in small apps. It lost because it loses people's writing without telling them.

Merging edits automatically, as real-time editors do, would be nicer for users, but is a far larger project.

## Cost we accept

- Clients must keep the version and handle a 412.
- Two people editing different fields of one note still conflict.
- Deleting does not require `If-Match`, so a note can be deleted just after someone else edited it. We accepted that because the person deleting wants it gone whatever it says.

## Revisit when

Conflicts become common enough to annoy people. Merging changes to different fields would be the first step.
