# ADR 0005: A visibility flag for sharing

**Status:** accepted. **Close call:** yes, against a grants table.

## Context

The requirement says the _service_ is "used and shared amongst several small teams". It does not say whether people share notes, or with whom. We assumed that teams are separate, and that people want to share some notes with their team but not all of them.

## Decision

The first version had five tables: `users`, `sessions`, `teams`, `memberships` and `notes`. Details are in [data-model.md](../data-model.md).

Each note has one team, one author, and a `visibility` that is either `private` (the default) or `team`. A note is visible to a team member when:

> they wrote it, **or** its visibility is `team`.

Reading, listing and searching all use that one rule. Two tables were added later: `audit_events` ([ADR 0012](0012-audit-log.md)) and `note_versions`, whose visibility rule builds on this one ([ADR 0013](0013-version-history.md)).

## Main reason

One short rule decides who sees a note, so it can be tested in every combination. Starting private means a mistake keeps a note hidden instead of exposing it.

## Strongest alternative

**A grants table**, with one row per person or team a note is shared with. It can express per-person and cross-team sharing, which a flag cannot. It lost because the requirement does not ask for either, every read and search would become more complex, and the permission tests would multiply. The full design is in [future-sharing-grants.md](../future-sharing-grants.md). It adds a table beside the flag, so choosing the flag now does not close that door.

## Cost we accept

- No sharing with one colleague, and none across teams.
- A note belongs to one team for good. Moving it means copying it.
- When an author leaves, their team notes stay with the team and their private notes are kept but nobody can read them. They come back if the author rejoins.

## Revisit when

Users ask to share with some teammates but not others, or with another team.
