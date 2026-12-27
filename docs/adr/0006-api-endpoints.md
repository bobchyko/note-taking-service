# ADR 0006: REST, with everything nested under a team

**Status:** accepted. **Close call:** no.

## Decision

A REST API under `/api/v1`. Members and notes are nested under their team: `/teams/{teamId}/members` and `/teams/{teamId}/notes`. The shared rules (errors, paging, order of checks) are in [api-conventions.md](../api-conventions.md).

Two choices matter most:

- **Checks run in a fixed order.** Token, malformed ID, team membership, request body, note, permission, then version. A caller learns nothing about something they may not see, not even through a validation error.
- **Every error has the same shape**, RFC 9457 "problem details", plus a stable `code` for programs to branch on.

## Main reason

With the team in the URL, one middleware checks membership for every team route, and every note query has a team ID to filter by. Forgetting the team is hard, because the route has nowhere to work without it.

## Strongest alternative

**Flat routes**, such as `/notes/{noteId}` and `/notes?teamId=...`. The URLs are shorter, and "all my notes" would be natural. They lost because the team has to be looked up from the note first, so each handler must remember its own isolation check.

GraphQL was not close. It suits clients with varied needs, and we have a handful of simple resources.

## Cost we accept

- No single call for "all my notes" across teams. A client asks once per team.
- Longer URLs, and clients must keep the team ID with the note ID.

## Revisit when

A client needs a cross-team view, or cross-team sharing is built. Both need routes outside `/teams/{teamId}`.
