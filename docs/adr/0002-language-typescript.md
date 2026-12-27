# ADR 0002: TypeScript on Node 24

**Status:** accepted. **Close call:** no, given what we know best.

## Decision

The service is written in strict TypeScript, runs on Node 24 as ES modules, and is compiled with `tsc`.

## Main reason

Familiarity. We work fastest in TypeScript and can explain every line of it. For a small service with a short deadline, that matters more than any property of the language. Strict types also catch mistakes at the edges, where data arrives from HTTP and from the database.

## Strongest alternative

**Go.** It produces one small binary, has a simple concurrency model and needs fewer dependencies. It lost only because we would have been slower in it. Nothing in the requirement needs what Go does better.

## Cost we accept

- Types disappear at run time, so all outside input is checked again with Zod.
- A build step, and a larger dependency tree to keep up to date.
- TypeScript is pinned to 6.0.3, because the lint tooling we use does not support newer releases yet.

## Revisit when

A CPU-heavy feature arrives, or the people maintaining the service know another language better.
