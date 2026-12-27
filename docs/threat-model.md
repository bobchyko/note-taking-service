# Threat model

What we protect, from whom, how, and what is still exposed. It describes the service as it is in this repository. It is a design review by its authors, not an independent audit, and it claims no compliance with any standard.

## What we protect

1. **Notes**, above all private ones: their content, and the fact that they exist.
2. **Accounts:** passwords and login tokens.
3. **The audit log:** a truthful record of who accessed what.

## Where trust changes

- **Client to API:** nothing from a client is trusted. Every request is checked for login, then team membership, then permission.
- **One team to another:** they share an app and a database, so only our checks keep them apart.
- **Member to admin:** an admin manages the team, but may not read private notes.
- **App to database:** the app connects as the owner of the tables, so whoever controls the app controls the data.

## Threats and answers

| Threat                                              | What we do                                                                                                                                   | What is left                                                                                          |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Someone reads another team's notes                  | Membership is read from the database on every request, and every note query filters by team. Tests try each kind of user on every team route | A mistake in our code. Row-level security would be a second barrier                                   |
| An admin reads a private note                       | The policy has no exception for admins, and lists, search and the audit log follow the same rule                                             | Anyone with direct database access can read everything                                                |
| Sharing a note exposes its private drafts           | A version is visible to others only if it was shared itself and the note still is. The audit log follows the same rule                       | Gaps in the version numbers show that there were drafts ([ADR 0013](adr/0013-version-history.md))     |
| A secret is left in a shared note by mistake        | The author can un-share or delete the note                                                                                                   | **Editing it out is not enough:** the team can still read the earlier version                         |
| Someone finds out that a hidden note or team exists | Hidden and missing get the same 404, and IDs are random                                                                                      | Small timing differences ([ADR 0012](adr/0012-audit-log.md))                                          |
| A removed or demoted person keeps access            | Changes re-check the role after taking a lock                                                                                                | They can still finish creating or changing one note if that request was already in progress           |
| Password guessing                                   | Slow scrypt hashes, a 12-character minimum, a limit per client address, and the same answer for a wrong email                                | Guessing from many addresses at once. There is no second factor                                       |
| A stolen login token                                | Random tokens that expire, can be cancelled, are stored hashed and are kept out of logs                                                      | It works until it expires or is cancelled. There is no "log out everywhere"                           |
| Registering with someone else's email address       | Nothing yet                                                                                                                                  | **An admin could add an impostor to a team.** Emails are not verified, so check with the person first |
| Finding out who has an account                      | Login does not reveal it                                                                                                                     | Registration, and adding a member, do ([ADR 0009](adr/0009-authorization.md))                         |
| Injected SQL or oversized input                     | Queries use parameters, input is validated, and body size is limited                                                                         | Note text is returned as written, so a client that shows it as HTML must escape it                    |
| Someone denies what they did, or edits the log      | Note access is logged, changes in the same transaction, and a trigger blocks edits                                                           | The table owner can remove the trigger. Logins and membership changes are not logged                  |
| Overloading the service                             | Limits on login, registration, page size and body size                                                                                       | No general rate limit. Refused requests can fill the audit log                                        |
| A malicious or vulnerable dependency                | Pinned versions, install scripts off, scans in CI, and a locked-down container                                                               | Scans find only known problems, and do not cover Node.js itself or the Postgres image                 |

## Before a real deployment

These are left out on purpose, because the service is built to run on one machine for review:

1. **HTTPS**, from a reverse proxy, plus the proxy setting that the rate limits need to see real client addresses.
2. **Real secrets.** The database password in `docker-compose.yml` and the demo accounts are public. Leave `SEED_DEMO_DATA` off.
3. **Separate database roles:** one that owns the tables and runs migrations, and one for the app that can only add to the audit log.
4. **Verified emails or single sign-on**, which closes the impostor gap above.
5. **Encrypted storage and backups**, and a copy of the audit log on another system.

## How classification labels would fit

We did not build these. A label that nobody has the authority or process to assign would only look like security. If the need were real:

- **Data:** each note gets a label, and each person a clearance that comes from a trusted identity provider, never from the user or a team admin.
- **Rule:** one more condition in [`canViewNote`](../src/authz/policy.ts) and in the matching database filter: the clearance must cover the label. Role and authorship would not override it.
- **Hiding:** a note above someone's clearance would be a 404, like any hidden note today.
- **Changes:** raising a label takes effect on the next request. Lowering one needs a separate, logged approval.
- **Enforcement:** row-level security moves from "nice to have" to required, so that one missed filter cannot leak a note.
