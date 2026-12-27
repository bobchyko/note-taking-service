# ADR 0003: Express 5 with Zod

**Status:** accepted. **Close call:** yes, against Fastify.

## Decision

HTTP is handled by Express 5. Zod schemas validate every request, and the same schemas generate the OpenAPI document that Swagger UI shows at `/docs`.

## Main reason

Express is the most widely known Node framework, so almost any reviewer or new teammate can read this code without learning a framework first. Version 5 also passes errors from async handlers to the error handler, which removes the main annoyance of version 4.

## Strongest alternative

**Fastify.** It is mature and well supported, and has validation, serialisation and good logging built in. With a plugin it derives API docs from route definitions. It lost because fewer people know it, and we preferred writing a little glue code to asking readers to learn its plugin system.

## Cost we accept

- We wrote the glue ourselves: body and query validation (`src/http/validate.ts`) and the error format (`src/http/problem.ts`).
- Each route is registered for the docs separately from its handler, so the two can drift apart. Tests guard against that: they compare the mounted routes with the document, and the committed `docs/openapi.json` with a fresh export.

## Revisit when

The glue code keeps growing, or HTTP handling becomes a measured bottleneck.
