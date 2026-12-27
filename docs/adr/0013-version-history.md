# ADR 0013: Keep every version, and keep private drafts private

**Status:** accepted. **Close call:** yes, on letting authors restore a private draft into a shared note.

## Context

[ADR 0010](0010-concurrent-edits.md) stops people overwriting each other by accident. It does not help when an accepted edit was a mistake. [ADR 0007](0007-scope.md) left version history out, because of time and because it raises a privacy question: what happens to the drafts when a private note is shared?

## Decision

The table `note_versions` keeps the title, body and visibility of every version of a note, who made it and when. Each row is written in the same transaction as the change to the note.

**Who sees a version.** The author sees all of them. Everyone else, admins included, sees a version only when both are true:

> the version was shared with the team, **and** the note is shared with the team now.

- Sharing a note therefore publishes what it says at that moment, not the drafts before it. The version created by sharing is visible: it is what teammates can read anyway.
- Un-sharing hides the whole history from everyone else. Sharing again brings back the versions that were shared before, but not those written in between.
- A hidden version gives the same 404 as one that does not exist, and the list does not say that anything was left out.

**Restoring** copies the old title and body into a new version. It never rewrites history, so it can be undone. It needs the same permission and the same `If-Match` as an edit.

- **It never changes who can see the note.** Otherwise an admin could share or hide a note by restoring it.
- **Nobody can restore a version they cannot see.**
- **An author may restore a private draft into a shared note**, which publishes that text. It is their text and their explicit action, no different from pasting it in. The API documentation warns about it.
- **Permission is checked before the version is looked up**, so 403 comes before the version's 404. A member who may not edit gets the same 403 for a visible, a hidden and a missing version. The usual order would have worked too, but this one leaks nothing without having to be careful.

**The audit log** ([ADR 0012](0012-audit-log.md)) records listing, viewing and restoring, and refusals. An event about a hidden version is stored as private, so admins never see it. That covers the author reading an old draft, and anyone's refused attempt. Events do not contain version numbers: "restored version 2" would tell admins about a version 2 they cannot see.

**Notes from before this feature** start their history with the version they had when the migration ran. What they said earlier is unknown. The version is credited to whoever last changed the note according to the audit log. If the last change is older than the audit log, nobody knows who made it, and the author is credited.

## Main reason

A bad edit can be undone, and sharing a note stays as safe as it was.

## Strongest alternative

**Showing the whole history to everyone who can read the note**, as many wikis do. It is simpler to build and to explain. It lost because someone who shares a finished note does not expect to share the drafts as well, and cannot take that back.

Starting a new history at each sharing would also be safe, but the author would lose the drafts.

## Cost we accept

- **Editing no longer removes text from view.** If someone puts a password in a shared note and edits it out, the team can still read the old version. Un-sharing hides it only until the note is shared again. Only deleting the note removes it.
- **Gaps in the numbers are a hint.** Someone who sees versions 3 and 4 can guess that 1 and 2 were private. The current version number already showed how many edits there were. They learn nothing about what those versions said.
- **A restored draft can be noticed.** Admins see that the author restored something. If the text matches no version they can see, it came from one they cannot.
- **An audit event does not say which version was used**, not even to someone reading the database.
- **Timing could tell a hidden version from an unknown one**, because the refusal is written down first. This matters only for notes older than this feature, since all other version numbers up to the current one are known to exist.
- **Storage grows with every edit**, a full copy each time and with no limit. Notes are small, and copies are simpler and safer to read back than differences.

## Revisit when

Storage becomes a problem, or people need to remove one version, for example to erase a leaked secret without losing the note.
