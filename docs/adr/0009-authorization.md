# ADR 0009: Two roles, private from admins too, and 404 for outsiders

**Status:** accepted. **Close call:** yes, on who may edit a shared note.

## Decision

- A team has `admin`s and `member`s. Admins rename or delete the team and manage its members. The person who creates a team is its first admin.
- **Private notes** are visible to their author only. Team admins get a 404 as well.
- **Team notes** can be read by every member. The author or an admin can edit or delete them.
- **Only the author changes visibility**, so an author can always stop sharing, and an admin cannot publish or hide someone else's note.
- **People outside a team get 404** for everything in it. A 403 would confirm that the team or note exists.
- **A team always has an admin.** Removing or demoting the last one is refused. The check locks the team row first, so two admins leaving at the same moment cannot both succeed.

**An exception to the usual order of checks:** adding a member checks for the admin role (403) before looking up the email (404). In the usual order, any plain member could test which addresses are registered. Restoring an earlier version also checks permission first ([ADR 0013](0013-version-history.md)).

Every rule is a pure function in `src/authz/policy.ts`. The full table is in [authorization.md](../authorization.md).

Membership is read from the database on each request, so a removed member loses access from their next one. Changes to a note lock the note, and changes to a team or its members lock the team. Each then reads the caller's role again before checking permission, in the same transaction. So an admin cannot still change a note that was made private in between, and someone who lost the right while waiting for the lock is refused. For notes this narrows the gap but does not close it: see the costs below.

## Main reason

"Private" has to mean private, or people will not write honest notes. The same reasoning covers outsiders: whether something exists is information too.

## Strongest alternative

**Wiki-style editing**, where any member edits any team note. It suits small teams that trust each other, and it was the closest call here. It lost because sharing something to be read should not silently hand over control of it. Switching means changing one rule in the policy file and its tests.

Letting admins read private notes was the other option. It would make recovery and moderation easier, but would break the promise above.

## Cost we accept

- Nobody can recover a private note once its author is gone, not even an admin.
- A 404 is less helpful than a 403 to someone who followed a real link and lacks access.
- Deleting a team permanently deletes all its notes, including private ones the admin could never read.
- Admins add people by email, which reveals whether an address is registered. Anyone can create a team, so any logged-in user can do this. Registration reveals the same thing when an address is taken. Invitations that people accept would close the first gap.
- Changing a note locks the note, not the caller's membership. If they are demoted or removed after their role was read again, that one change still finishes, and the next one is checked against their new role. Locking the membership row as well would close the gap, at the price of one more lock on every change.
- Creating a note takes no team lock, so someone removed at that very moment can still add one last note. It stays in the team like any other leaver's note.
- After an author leaves, nobody can change the visibility of their team notes. Admins can still edit or delete them.

## Revisit when

Teams ask to edit together, need a read-only role, or have legal reasons to recover private notes.
