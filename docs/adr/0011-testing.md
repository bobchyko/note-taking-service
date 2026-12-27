# ADR 0011: Test through HTTP against a real Postgres

**Status:** accepted. **Close call:** no.

## Decision

- **Unit tests** cover pure logic: every combination in the permission policy, cursors, hashing and configuration. They need no Docker.
- **Integration tests** send HTTP requests to the app with a real Postgres behind it. One throwaway container serves the whole run, and each test file gets its own database, cloned from a migrated template.
- **Isolation tests** try each kind of user against every team route, and fail if a mounted team route is missing from their list. These check who is let in, not what the answers contain, so separate tests look for other teams' data and private notes in the answers. Together they are the most important tests here.
- **Smoke tests** start the real server process.
- CI requires 90% line coverage.

Tests create their own users and never rely on the demo data.

## Main reason

The riskiest parts are SQL filters, constraints, locks and transactions. A fake database would agree with whatever we believed about them. Only Postgres can show that two admins leaving at once are handled.

## Strongest alternative

**Mocking the repositories**, with a few end-to-end tests on top. Tests would start faster and need no Docker. It lost because the mocks would hide exactly the mistakes we fear most, such as a query missing its team filter.

## Cost we accept

- `npm test` needs Docker running, and waits for a container to start.
- A line coverage number is a weak signal. It shows that code ran, not that the right thing was checked. We keep the rule because it is the only automatic check across the whole codebase, and it catches new code that has no tests at all. The check that every team route is in the isolation suite says more, but only about access to those routes. Mutation testing, which changes the code and expects a test to fail, would be the next step.

## Revisit when

The suite becomes slow enough that people avoid running it.
