# ADR 0008: Random bearer tokens stored in the database, not JWTs

**Status:** accepted. **Close call:** no, for a single service.

## Decision

- People register with an email address, a display name and a password of 12 to 128 characters.
- Logging in returns a random 256-bit token, sent as `Authorization: Bearer <token>`. It lasts 7 days by default (`SESSION_TTL_DAYS`).
- The database stores only a SHA-256 hash of the token, in `sessions`. Logging out deletes that row.
- Passwords are hashed with scrypt, which is built into Node.
- A failed login gives the same answer, after comparable work, whether the email or the password was wrong.
- Registration and failed logins are rate-limited per client IP.

## Main reason

We run one service, and it already reads the database on every request to check team membership. A JWT's main benefit is verifying a user _without_ a lookup, which would save us nothing.

A stored token can also be cancelled. Deleting its row makes logout, or cancelling a stolen token, take effect on the next request.

## Strongest alternative

**JWT.** It is well known, and it is the right tool when several services verify users on their own. It lost here because:

- It adds a signing key that we would have to protect and rotate.
- It stays valid until it expires, so logout is hard to do properly.
- Putting team roles in it would let a removed member keep access until expiry.
- The usual fix, short-lived JWTs plus stored refresh tokens, brings the sessions table back with more code around it.

To be precise about one point: opaque tokens are not what makes _removal from a team_ immediate. That comes from checking membership in the database on every request ([ADR 0009](0009-authorization.md)), and it would work with a JWT that carried only a user ID.

## Cost we accept

- One small indexed lookup per request.
- JWT is more familiar to some reviewers.
- Rate-limit counters are kept in memory, so each instance counts separately. The service also does not read proxy headers, so behind a reverse proxy all clients would share one limit until that is configured.
- Expired sessions are refused at once, but their rows are deleted only when that person next logs in. Rows of people who never return stay behind.
- Emails are not verified and passwords cannot be reset, because we send no email.

## Revisit when

We split into several services that verify users independently, or adopt an outside identity provider such as Auth0 or Okta.
