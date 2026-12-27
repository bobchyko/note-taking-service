# Note-taking service

A REST API where several small teams write notes and share them within their team. Notes start private, and the author can share one with the whole team. Teams never see each other's notes.

It is built with TypeScript, Express and Postgres.

- [What we were asked for, and what we assumed](#what-we-were-asked-for-and-what-we-assumed)
- [Quickstart](#quickstart)
- [Demo accounts](#demo-accounts)
- [Try it in the browser](#try-it-in-the-browser)
- [Try it in the terminal](#try-it-in-the-terminal)
- [Configuration](#configuration)
- [Testing](#testing)
- [Documentation](#documentation)
- [Design choices we spent the most time on](#design-choices-we-spent-the-most-time-on)
- [What we would change, add or stop doing with more time](#what-we-would-change-add-or-stop-doing-with-more-time)

## What we were asked for, and what we assumed

> "you're building the backend for a note taking service used and shared amongst several small teams. users need somewhere to capture and work with their notes"

**What is clear:** several small teams use one service, and people capture and work with notes.

**What is not:** "shared" describes the service, not the notes. The text never says whether people share notes, with whom, or who may edit them.

So we made four assumptions:

1. **Teams are separate.** One team never sees another's notes.
2. **People share some notes with their team, not all.** Notes start private, and the author can share one with the whole team.
3. **Sharing lets teammates read.** Only the author and team admins can edit.
4. **"Work with" means view, edit, delete, list and search.**

If we are wrong about sharing with one person or across teams, that [adds a table beside the current flag](docs/future-sharing-grants.md). If teammates should edit each other's notes, that changes one permission rule. The reasoning is in the records on [sharing](docs/adr/0005-schema-and-sharing.md), [scope](docs/adr/0007-scope.md) and [editing](docs/adr/0009-authorization.md).

## Quickstart

**You need Docker, and it must be running.** Nothing else is required to try the service.

```bash
docker compose up --build
```

This starts Postgres and the API, creates the tables and adds demo data. When the log says `Server listening`, open <http://localhost:3000/docs>.

If port 3000 or 5432 is taken, choose others:

```bash
export APP_PORT=3100 DB_PORT=5433
docker compose up --build
```

Set them in every terminal you use for this project, and use the new port in the links below.

To stop, press Ctrl+C and run `docker compose down`. Your data is kept. `docker compose down -v` deletes it.

To run the app from source instead, see [docs/development.md](docs/development.md).

## Demo accounts

They all use the password `demo-password-123`.

| Email               | Team Red | Team Blue |
| ------------------- | -------- | --------- |
| `alice@example.com` | admin    |           |
| `bob@example.com`   | member   |           |
| `carol@example.com` |          | admin     |
| `dave@example.com`  | member   | member    |

Each team has some private and some shared notes. The accounts exist only when `SEED_DEMO_DATA=true`, which Docker Compose sets. Never turn it on in a real deployment, because the password is public.

You can also create your own account with `POST /auth/register`.

## Try it in the browser

1. Open <http://localhost:3000/docs>.
2. Open `POST /api/v1/auth/login`, choose "Try it out", and send a demo email and password.
3. Copy the `token` from the response.
4. Choose "Authorize" at the top, paste the token and confirm. Every later call is made as that user.
5. Call `GET /api/v1/teams` to get a team ID, then try the notes endpoints with it.

To become someone else, log in as them and authorize again. Reloading the page forgets the token. To edit a note, put its version in the `If-Match` field, with the quotes, such as `"1"`.

## Try it in the terminal

Run these in bash or zsh, from this folder, while the service is running. They need only `curl` and Docker.

**Set up.** `json` reads one value out of a response, using Node inside the app container.

```bash
BASE="http://localhost:${APP_PORT:-3000}/api/v1"

json() {
  docker compose exec -T app node -pe "JSON.parse(require('fs').readFileSync(0, 'utf8')).$1"
}

login() {
  curl -s "$BASE/auth/login" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$1\",\"password\":\"demo-password-123\"}" | json token
}

ALICE=$(login alice@example.com)
BOB=$(login bob@example.com)
CAROL=$(login carol@example.com)

RED=$(curl -s "$BASE/teams" -H "Authorization: Bearer $BOB" |
  json 'items.find((team) => team.name === "Team Red").id')
```

**Bob writes a note.** It is private, because that is the default.

```bash
NOTE=$(curl -s "$BASE/teams/$RED/notes" -H "Authorization: Bearer $BOB" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Launch plan","body":"First draft"}' | json id)
```

**A private note is hidden, even from an admin.** Alice is the admin of Team Red, and gets a 404.

```bash
curl -s -w '\n%{http_code}\n' "$BASE/teams/$RED/notes/$NOTE" -H "Authorization: Bearer $ALICE"
```

**Bob shares it.** `If-Match` names the version he is changing. The response has `"visibility":"team"` and `"version":2`.

```bash
curl -s -w '\n%{http_code}\n' -X PATCH "$BASE/teams/$RED/notes/$NOTE" \
  -H "Authorization: Bearer $BOB" -H 'Content-Type: application/json' \
  -H 'If-Match: "1"' -d '{"visibility":"team"}'
```

**Now Alice can read it.** The same request as before returns 200.

```bash
curl -s -w '\n%{http_code}\n' "$BASE/teams/$RED/notes/$NOTE" -H "Authorization: Bearer $ALICE"
```

**Another team still cannot.** Carol is in Team Blue only. She gets a 404 that does not say whether the team or the note exists.

```bash
curl -s -w '\n%{http_code}\n' "$BASE/teams/$RED/notes/$NOTE" -H "Authorization: Bearer $CAROL"
```

**A stale edit is rejected.** Alice edits version 2, which creates version 3. Bob then tries to edit version 2 as well, and gets a 412 instead of overwriting her change.

```bash
curl -s -w '\n%{http_code}\n' -X PATCH "$BASE/teams/$RED/notes/$NOTE" \
  -H "Authorization: Bearer $ALICE" -H 'Content-Type: application/json' \
  -H 'If-Match: "2"' -d '{"body":"Reviewed by Alice"}'

curl -s -w '\n%{http_code}\n' -X PATCH "$BASE/teams/$RED/notes/$NOTE" \
  -H "Authorization: Bearer $BOB" -H 'Content-Type: application/json' \
  -H 'If-Match: "2"' -d '{"body":"Second draft"}'
```

**Search and clean up.** The search finds the note, and the delete returns 204.

```bash
curl -s "$BASE/teams/$RED/notes?q=launch&limit=5" -H "Authorization: Bearer $BOB"

curl -s -w '\n%{http_code}\n' -X DELETE "$BASE/teams/$RED/notes/$NOTE" -H "Authorization: Bearer $BOB"
```

## Configuration

Settings are environment variables, checked at startup. [.env.example](.env.example) is a starting point for running from source.

| Variable                    | Default        | Meaning                                                            |
| --------------------------- | -------------- | ------------------------------------------------------------------ |
| `DATABASE_URL`              | none, required | Postgres connection string                                         |
| `PORT`                      | `3000`         | Port the app listens on                                            |
| `NODE_ENV`                  | `development`  | `development`, `test` or `production`                              |
| `LOG_LEVEL`                 | `info`         | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`     |
| `SESSION_TTL_DAYS`          | `7`            | Days until a login expires                                         |
| `AUTH_RATE_LIMIT_MAX`       | `20`           | Failed logins, and registrations, allowed per client IP and window |
| `AUTH_RATE_LIMIT_WINDOW_MS` | `900000`       | Length of that window, 15 minutes by default                       |
| `SEED_DEMO_DATA`            | `false`        | Create the demo accounts and notes at startup                      |

Docker Compose sets what it needs itself. From your shell or `.env` it reads only `APP_PORT`, `DB_PORT` and `LOG_LEVEL`.

## Testing

You need Node 24 or newer, and Docker running.

```bash
npm ci
npm test
```

The tests start their own throwaway Postgres, so the service does not have to be running and its data is not touched. For the tests that need no Docker, run `npx vitest run --project unit`.

The most important tests check that nobody sees what they should not: each kind of user is tried against every team route, and a new team route that is left out fails the tests. [ADR 0011](docs/adr/0011-testing.md) explains the approach.

## Documentation

- [Decisions on one page](docs/decisions.md), with links to every decision record
- [Architecture](docs/architecture.md): the parts, and what happens to a request
- [Data model](docs/data-model.md): tables, constraints and indexes
- [Who can do what](docs/authorization.md): the full permission table
- [API conventions](docs/api-conventions.md): errors, paging and conflicting edits
- [Development](docs/development.md): running from source, commands and migrations
- [Sharing with one person or another team](docs/future-sharing-grants.md): designed, not built

## Design choices we spent the most time on

**How sharing works** ([ADR 0005](docs/adr/0005-schema-and-sharing.md)). A note is private or shared with its whole team. One rule then decides who sees it, so we can test every combination. We gave up sharing with one person or with another team, and wrote down [how we would add it](docs/future-sharing-grants.md).

**Who can do what, and what outsiders learn** ([ADR 0009](docs/adr/0009-authorization.md)). Private means private from admins too. People outside a team always get a 404, because a 403 would confirm that something exists. Most of the care went into requests that arrive together: every change to a team, its members or an existing note takes a lock and then checks the caller's role again, so someone demoted or removed a moment earlier cannot still make it. We gave up letting admins recover private notes, and some helpful error messages.

**Postgres instead of SQLite** ([ADR 0004](docs/adr/0004-storage-postgres.md)). This was close. Postgres is nearer to how a service for several teams really runs, with many people writing at once and more than one app server. Its row locks are also what make the rule above hold. We gave up running and testing without Docker.

Two more choices were questioned and settled before we built anything: [random tokens instead of JWTs](docs/adr/0008-authentication.md), and [Express instead of Fastify](docs/adr/0003-framework-express.md).

## What we would change, add or stop doing with more time

**Add**

- **Version history**, first. We stop people overwriting each other, but a bad edit that was accepted cannot be undone. The hard part is privacy: sharing a note must not reveal drafts from when it was private.
- Password reset, which needs a way to send email.
- [Sharing with one person or another team](docs/future-sharing-grants.md).
- A view of all my notes across teams.

**Change**

- Let Postgres enforce team isolation as well, through row-level security. A query that forgot its team filter would then return nothing.
- Replace adding people by email with invitations they accept. Today an admin finds out whether an address is registered.
- Give team deletion a grace period. Today it is immediate and permanent.
- Rank search results. Today search finds plain text and sorts by date.

**Stop**

- Requiring a coverage percentage in CI. It shows that code ran, not that it was checked. A test already fails if a team route is missing from the isolation tests, and that tells us more.
- Maintaining the [permission table](docs/authorization.md) by hand. We would generate it from the policy code.
