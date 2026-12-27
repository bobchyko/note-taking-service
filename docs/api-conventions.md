# API conventions

These rules apply to every endpoint. For the endpoints themselves, open Swagger UI at `/docs` on a running service. The OpenAPI document is served at `/docs/json`.

## Basics

- The base path is `/api/v1`. Only `/healthz` and `/docs` are outside it.
- Requests and responses are JSON. Send `Content-Type: application/json` with a body.
- Field names are `camelCase`, IDs are UUIDs, and timestamps are ISO 8601 in UTC.
- Unknown fields in a body or query string are rejected, so a typo gives an error instead of being ignored.
- Bodies may be up to 512 KB.

## Logging in

`POST /auth/login` returns a token. Send it with every other request:

```http
Authorization: Bearer <token>
```

It lasts 7 days by default. `POST /auth/logout` cancels the token used to call it, and no others. See [ADR 0008](adr/0008-authentication.md).

## Order of checks

Team routes check in this order and stop at the first failure:

1. 401: no valid token.
2. 400: an ID in the path is not a UUID.
3. 404: you are not in this team, or it does not exist.
4. 400: the body or query string is invalid.
5. 404: the note or member does not exist, or you may not know that it does.
6. 403: you can see it, but may not do this.
7. 428, then 412: the `If-Match` header is missing, then out of date.

The order is part of the design: an earlier error never reveals something that a later check would hide. For the same reason there is one exception. Adding a member answers 403 to non-admins before it looks up the email, so they cannot use it to test who is registered.

## Errors

Every error uses `application/problem+json` ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)):

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "The request is not valid.",
  "code": "VALIDATION_ERROR",
  "errors": [{ "path": "title", "message": "..." }]
}
```

Branch on `code`. The wording of `detail` may change. `errors` appears only for validation errors.

| Status | Code                    | Meaning                                                             |
| ------ | ----------------------- | ------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`      | A path ID, query value or body is invalid, or the JSON is malformed |
| 400    | `INVALID_CURSOR`        | The `cursor` did not come from this API                             |
| 401    | `UNAUTHENTICATED`       | The token is missing, unknown, expired or logged out                |
| 401    | `INVALID_CREDENTIALS`   | Wrong email or password. We do not say which                        |
| 403    | `FORBIDDEN`             | You can see this, but may not do that                               |
| 404    | `NOT_FOUND`             | It does not exist, or you may not know that it does                 |
| 404    | `USER_NOT_FOUND`        | No registered user has the email address you tried to add           |
| 409    | `EMAIL_TAKEN`           | An account with this email address already exists                   |
| 409    | `ALREADY_MEMBER`        | This person is already in the team                                  |
| 409    | `LAST_ADMIN`            | This would leave the team without an admin                          |
| 412    | `PRECONDITION_FAILED`   | The note changed since you read it                                  |
| 413    | `PAYLOAD_TOO_LARGE`     | The body is too large                                               |
| 428    | `PRECONDITION_REQUIRED` | The `If-Match` header is missing                                    |
| 429    | `RATE_LIMITED`          | Too many attempts. `Retry-After` says how long to wait              |
| 500    | `INTERNAL_ERROR`        | Our fault. Details are in the server log, not in the response       |

`/healthz` is the exception: it answers `{"status":"ok"}`, or 503 with `{"status":"unavailable"}`.

## Editing a note

Reading, creating or editing a note returns its version as an `ETag`, and also as `version` in the body. Send it back when you edit:

```http
PATCH /api/v1/teams/{teamId}/notes/{noteId}
If-Match: "3"
```

The quotes are part of the value. On a 412, read the note again, reapply your change and retry. `If-Match: *` is treated as missing, because it would allow the blind overwrite this check prevents. Deleting does not need the header. A `GET` of one note with `If-None-Match` answers 304 if the version is unchanged. See [ADR 0010](adr/0010-concurrent-edits.md).

## Listing and searching notes

`GET /teams/{teamId}/notes` returns the notes you can see, newest first:

| Parameter    | Meaning                                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `limit`      | Page size, 1 to 100. The default is 20                                                                      |
| `cursor`     | The `nextCursor` of the previous page                                                                       |
| `q`          | Text to find in the title or body, ignoring case, up to 200 characters. `%` and `_` have no special meaning |
| `visibility` | `private` or `team`                                                                                         |
| `authorId`   | Only notes by this person                                                                                   |

```json
{ "items": [], "nextCursor": null }
```

A `nextCursor` of `null` means this was the last page. Keep the filters the same while paging. Cursors mark a position, not a page number, so notes added or deleted in the meantime do not cause repeats or gaps. Treat them as opaque text.

The audit log, `GET /teams/{teamId}/audit-events`, takes `limit` and `cursor` in the same way.

Lists of teams and members are not paged, because we expect them to stay small. They return `{ "items": [...] }` as well, so paging can be added without breaking clients.

## Rate limits

Registration and failed logins are limited per client IP: 20 each in 15 minutes by default. Successful logins do not count once they finish, but logins still in progress do, so more than 20 at the same moment from one address can also get a 429. Responses carry `RateLimit` headers. Other endpoints have no limit.
