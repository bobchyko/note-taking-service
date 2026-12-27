# Note-taking service

A REST API where several small teams write notes and share them within their team. Notes start private, and the author can share one with the whole team. Teams never see each other's notes.

Every time someone views, changes, shares or deletes a note, or is refused, it is recorded in an append-only log. Team admins can read it at `GET /api/v1/teams/{teamId}/audit-events`, without learning about anyone's private notes ([ADR 0012](docs/adr/0012-audit-log.md)).

Every edit keeps the earlier version, and the author or a team admin can restore one. Sharing a note does not reveal its earlier private drafts ([ADR 0013](docs/adr/0013-version-history.md)).

It is built with TypeScript, Express and Postgres, with assistance from Claude (Opus 5.6, Fable 5.2 and Haiku 5.5).

> **Cautious about running a stranger's code? Good.** [Before you run this](docs/reviewer-safety.md) lists what this repository runs, how to check it on GitHub first, and the safest way to try it.

## Start it

You need [Docker](https://docs.docker.com/get-started/get-docker/), and it must be running. Nothing else.

```bash
git clone https://github.com/bobchyko/note-taking-service.git
cd note-taking-service
docker compose up --build --wait
```

The first run downloads images, so it can take a few minutes. It is ready when the command finishes and both containers say `Healthy`. Demo accounts and notes are already in it.

## Log in

1. Open <http://localhost:3000/docs>. This page lists every endpoint and lets you call them.
2. Click `POST /api/v1/auth/login`, then **Try it out**.
3. The box already contains Alice's email and password. Click **Execute**.
4. Just below, under **Server response**, you should see code `200`. Copy the `token` value, without the quotes.
5. Scroll to the top, click **Authorize**, paste the token, click **Authorize** again, then **Close**. Paste only the token: the page adds the word `Bearer` itself.
6. Check that it worked: open `GET /api/v1/me`, click **Try it out**, then **Execute**. You should see Alice.

You are now logged in as Alice for every call, until you reload the page.

**To become someone else,** repeat steps 2 to 5, changing the email in step 3. In step 5, click **Logout** first. That only makes the page forget the old token. Everyone has the password `demo-password-123`:

| Email               | Team Red | Team Blue |
| ------------------- | -------- | --------- |
| `alice@example.com` | admin    |           |
| `bob@example.com`   | member   |           |
| `carol@example.com` |          | admin     |
| `dave@example.com`  | member   | member    |

## Things to try

Each call needs **Try it out**, then **Execute**. Whatever is in the boxes is sent, including the sample text, so change it to what you want. As Alice:

1. `GET /api/v1/teams` shows her team. Copy its `id`: the other calls ask for it as `teamId`.
2. `GET /api/v1/teams/{teamId}/notes` lists the notes she can see. Paste in the `teamId` and leave the rest as it is. Each note has an `id`, which other calls ask for as `noteId`.
3. `POST /api/v1/teams/{teamId}/notes` creates one. It is private unless you send `"visibility": "team"`.
4. `PATCH /api/v1/teams/{teamId}/notes/{noteId}` edits or shares it. Use the `id` of the note you just created, because only its author can share a note. Send only what you want to change: `{ "visibility": "team" }` shares it. Put the note's current `version` in `If-Match`, with the quotes: `"1"`.
5. Log in as Carol, who is in the other team, and list the notes of Alice's team. You get a 404.

Prefer the command line? The [terminal walkthrough](#try-it-in-the-terminal) shows sharing, privacy and edit conflicts in a few commands.

## If something goes wrong

| What you see                                 | What to do                                                                                                                 |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `Cannot connect to the Docker daemon`        | Start Docker, wait until it is ready, and try again.                                                                       |
| `port is already allocated`                  | Run `export APP_PORT=3100 DB_PORT=5433`, start it again, and use port 3100 in the links.                                   |
| `401` with `INVALID_CREDENTIALS` on login    | Check the email and password for typos or extra spaces.                                                                    |
| `401` with `UNAUTHENTICATED` on another call | Repeat steps 2 to 5 of [Log in](#log-in). Usually the page was reloaded, or the quotes or `Bearer` were pasted in as well. |
| `404` on a team you know exists              | You are logged in as someone who is not in that team.                                                                      |
| `429` on login                               | Too many failed attempts. Run `docker compose restart app` to reset the limit.                                             |
| Anything else                                | Look at `docker compose logs app`.                                                                                         |

**To stop it:** `docker compose down` keeps your data. `docker compose down -v` deletes it, so the next start has fresh demo data.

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

**Rather not run them yourself?** They run on GitHub for every pull request and every change to `main`. Open the [CI workflow](https://github.com/bobchyko/note-taking-service/actions/workflows/ci.yml) in the Actions tab to see the results. To start a new run, click **Run workflow** there, which needs write access to the repository.

The most important tests check that nobody sees what they should not. One set tries each kind of user against every team route and checks who is let in; a new team route that is left out fails the tests. Another checks that no data from other teams, and no private notes, appear in the answers. [ADR 0011](docs/adr/0011-testing.md) explains the approach.

## Documentation

- [How it works, in three pictures](docs/architecture.md): the parts, who can see what, and what happens during an edit
- [Decisions on one page](docs/decisions.md), with links to every decision record
- [Data model](docs/data-model.md): tables, constraints and indexes
- [Who can do what](docs/authorization.md): the full permission table
- [API conventions](docs/api-conventions.md): errors, paging and conflicting edits
- [Before you run this](docs/reviewer-safety.md): what runs on your machine, and how to check it
- [Threat model](docs/threat-model.md): what we protect, how, and what is still exposed
- [Development](docs/development.md): running from source, commands and migrations
- [Sharing with one person or another team](docs/future-sharing-grants.md): designed, not built

## Design choices we spent the most time on

**How sharing works** ([ADR 0005](docs/adr/0005-schema-and-sharing.md)). A note is private or shared with its whole team. One rule then decides who sees it, so we can test every combination. We gave up sharing with one person or with another team, and wrote down [how we would add it](docs/future-sharing-grants.md).

**Who can do what, and what outsiders learn** ([ADR 0009](docs/adr/0009-authorization.md)). Private means private from admins too. People outside a team always get a 404, because a 403 would confirm that something exists. Two parts took the most care:

- **Requests that arrive together.** Every change to a team, its members or an existing note takes a lock and then checks the caller's role again. Someone who lost the right while they waited is refused. A note edit that has already passed that check still finishes, but the next one is refused.
- **Features that could leak private notes.** [Version history](docs/adr/0013-version-history.md) never shows the team a note's earlier private drafts, unless the author restores one. The [audit log](docs/adr/0012-audit-log.md) never shows an admin what happened to a note while it was private.

We gave up letting admins recover private notes, and some helpful error messages.

**Postgres instead of SQLite** ([ADR 0004](docs/adr/0004-storage-postgres.md)). This was close. Postgres is nearer to how a service for several teams really runs, with many people writing at once and more than one app server. It can also enforce team isolation itself later, through row-level security. We gave up running and testing without Docker.

Two more choices were questioned and settled before we built anything: [random tokens instead of JWTs](docs/adr/0008-authentication.md), and [Express instead of Fastify](docs/adr/0003-framework-express.md).

## What we would change, add or stop doing with more time

**Add**

- Password reset, first, which needs a way to send email.
- [Sharing with one person or another team](docs/future-sharing-grants.md).
- A view of all my notes across teams.
- Membership and role changes in the audit log, which today covers only notes and refused requests from outside the team, and a limit on how long its entries are kept.
- Mutation testing, starting with the permission rules. It makes small changes to the code and checks that a test fails. Our 90% coverage rule shows only that code ran, not that the result was checked.

**Change**

- Let Postgres enforce team isolation as well, through row-level security. A query that forgot its team filter would then return nothing.
- Replace adding people by email with invitations they accept. Today an admin finds out whether an address is registered.
- Give team deletion a grace period. Today it is immediate and permanent.
- Give search an index and rank its results. Today it scans the team's notes for plain text and sorts by date.

**Stop**

- Writing an audit entry for every read, unless a customer needs it. It adds a write to each read, and a note cannot be read if its entry cannot be saved.
- Maintaining the [permission table](docs/authorization.md) by hand. We would generate it from the policy code.
