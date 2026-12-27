# ADR 0007: What we built, and what we left out

**Status:** accepted, and extended by [ADR 0013](0013-version-history.md). **Close call:** yes, for version history, which was left out at first and added later.

## Decision

We built what capturing and sharing notes needs, plus what makes those trustworthy:

- Accounts and login, teams, members and two roles.
- Notes that can be created, read, edited, deleted, listed and searched, and shared with the team.
- Isolation between teams, protection against overwriting someone's edit, and tests for both.
- Added later: a log of who accessed what ([ADR 0012](0012-audit-log.md)), and version history ([ADR 0013](0013-version-history.md)).

We left out anything that needs an outside service, and anything the requirement does not suggest.

## Main reason

We read "capture and work with their notes" as view, edit, delete, list and search. A small service whose privacy rules hold is worth more than a larger one where they might not.

## Strongest alternative

**Including version history from the start.** Without it we reject stale edits, but a bad edit that was accepted cannot be undone. It lost at first on time, and because it brings its own privacy question: sharing a note must not reveal drafts written while it was private. Once the rest worked there was time to answer that question properly, so we added it.

## Cost we accept

Not included:

- A user interface, real-time editing, attachments, tags and comments.
- Soft delete and ranked search.
- Per-person or cross-team sharing, public links and an "all my notes" view.
- Invitations, email verification, password reset, account deletion and single sign-on.
- Cloud deployment.

The sharpest gap is the forgotten password: without email there is no way to recover an account.

## Revisit when

Real teams start using it. Password reset should come before that.
