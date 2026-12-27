# ADR 0007: What we built, and what we left out

**Status:** accepted. **Close call:** yes, for version history.

## Decision

We built what capturing and sharing notes needs, plus what makes those trustworthy:

- Accounts and login, teams, members and two roles.
- Notes that can be created, read, edited, deleted, listed and searched, and shared with the team.
- Isolation between teams, protection against overwriting someone's edit, and tests for both.

We left out anything that needs an outside service, and anything the requirement does not suggest.

## Main reason

We read "capture and work with their notes" as view, edit, delete, list and search. A small service whose privacy rules hold is worth more than a larger one where they might not.

## Strongest alternative

**Adding version history.** It is the most useful missing feature: we reject stale edits, but a bad edit that was accepted cannot be undone. It lost on time, and because it brings its own privacy question. Sharing a note must not reveal drafts written while it was private. It is first on the list of what we would add.

## Cost we accept

Not included:

- A user interface, real-time editing, attachments, tags and comments.
- Version history, soft delete and ranked search.
- Per-person or cross-team sharing, public links and an "all my notes" view.
- Invitations, email verification, password reset, account deletion and single sign-on.
- Cloud deployment.

The sharpest gap is the forgotten password: without email there is no way to recover an account.

## Revisit when

Real teams start using it. Password reset and version history should come before that.
