# Development

You need Node 24 or newer, and Docker.

## Running the app from source

```bash
npm ci
cp .env.example .env
docker compose up -d db
npm run dev
```

This runs only Postgres in Docker. The app runs on your machine, restarts when you change a file, and listens on <http://localhost:3000>. It applies migrations at startup, and `.env.example` turns the demo data on.

If you already started everything with `docker compose up`, first run `docker compose stop app` to free the port.

If port 5432 is taken, set `DB_PORT` in `.env` and use the same port in `DATABASE_URL`.

[.npmrc](../.npmrc) turns off dependency install scripts, because nothing here needs them. See [Before you run this](reviewer-safety.md).

## Commands

| Command                  | What it does                                                |
| ------------------------ | ----------------------------------------------------------- |
| `npm run dev`            | Run from source and restart on changes                      |
| `npm run build`          | Compile to `dist/`                                          |
| `npm start`              | Run the compiled app                                        |
| `npm test`               | All tests. Needs Docker                                     |
| `npm run test:coverage`  | All tests, failing below 90% line coverage                  |
| `npm run lint`           | ESLint                                                      |
| `npm run format`         | Format every file with Prettier. `format:check` only checks |
| `npm run typecheck`      | Check types without compiling                               |
| `npm run db:generate`    | Create a migration from changes to the schema               |
| `npm run openapi:export` | Write [openapi.json](openapi.json) from the code            |

## Tests

```bash
npx vitest run --project unit          # fast, no Docker
npx vitest run --project integration   # starts its own Postgres
npx vitest run test/unit/policy.test.ts
```

The integration project starts a throwaway Postgres container and removes it afterwards. It does not touch the Compose database. Each test file gets its own database, so files can run in parallel. Helpers in `test/helpers/` create users, teams and notes directly in the database. See [ADR 0011](adr/0011-testing.md).

## Changing the database schema

1. Edit `src/db/schema.ts`.
2. Run `npm run db:generate` and read the SQL it writes to `drizzle/`.
3. Commit both. The migration runs the next time the app starts.

For SQL that Drizzle cannot describe, such as a trigger, create an empty migration with `npm run db:generate -- --custom --name <name>` and write it by hand.

Do not edit a migration that has already run somewhere. Add a new one.

## Adding an endpoint

1. Add the request and response schemas to the module's `schemas.ts`.
2. Add the route in `routes.ts`, with the middleware in this order: `requireAuth`, `requireMembership` for team routes, then `jsonBody` if it takes a body.
3. Put rules and transactions in `service.ts`, and queries in `repository.ts`. A note query must filter by team and by visibility.
4. New permissions go in `src/authz/policy.ts`, with unit tests. Update [authorization.md](authorization.md).
5. Describe the endpoint in `openapi.ts`, then run `npm run openapi:export`. Tests fail if a route is undocumented or the exported file is out of date.
6. Add the route to `test/integration/isolation-matrix.test.ts`. For team routes, a test fails until you do.

## Continuous integration

[.github/workflows/ci.yml](../.github/workflows/ci.yml) runs on pull requests and on pushes to `main`. One job runs lint, format, types, build and tests with coverage. Another builds the image, starts everything with Docker Compose and calls the health check.

[.github/workflows/security.yml](../.github/workflows/security.yml) runs on the same events and every Monday, because new vulnerabilities are published against code that has not changed:

- `npm audit` fails on a high or critical vulnerability in a production dependency.
- Trivy fails if it recognises a secret in the checked-out files, tests and documentation included, or a mistake in the Dockerfile rated high or critical. It does not search Git history.
- Trivy fails on a high or critical vulnerability in the app image's Alpine or npm packages if a fix exists.
- A software bill of materials (SBOM) listing those packages is attached to each run, in CycloneDX format.

Two things are not covered: Node.js itself, which Trivy does not detect in the image, and the Postgres image. Watch the [Node.js security releases](https://nodejs.org/en/blog/vulnerability), and rebuild with `docker compose build --pull --no-cache` to pick up base image fixes.

`drizzle-kit` currently brings in a moderate `esbuild` advisory. It is a development tool and is not in the image, so it does not fail the check.

## Starting over

```bash
docker compose down      # stop, keep the data
docker compose down -v   # stop and delete the database
```
