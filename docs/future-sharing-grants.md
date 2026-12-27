# Design: sharing with one person or another team

**This is not built.** It shows how sharing could grow beyond "the whole team", and that today's design leaves room for it. [ADR 0005](adr/0005-schema-and-sharing.md) explains why we started with a simple flag.

## What it would allow

The author of a note could share it with:

- one person, in the same team or not, or
- every member of another team,

to `read` or to `edit`. The existing `visibility` flag stays, and still means "my whole team can read this".

## Table

```sql
CREATE TABLE note_grants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id         uuid NOT NULL REFERENCES notes (id) ON DELETE CASCADE,
  grantee_user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  grantee_team_id uuid REFERENCES teams (id) ON DELETE CASCADE,
  permission      text NOT NULL,
  granted_by      uuid NOT NULL REFERENCES users (id),
  created_at      timestamptz(3) NOT NULL DEFAULT now(),

  CONSTRAINT note_grants_permission_valid CHECK (permission IN ('read', 'edit')),
  -- One user or one team, never both and never neither.
  CONSTRAINT note_grants_one_grantee CHECK (num_nonnulls(grantee_user_id, grantee_team_id) = 1),
  -- NULLs count as different here, so each constraint only affects its own kind of grant.
  CONSTRAINT note_grants_user_unique UNIQUE (note_id, grantee_user_id),
  CONSTRAINT note_grants_team_unique UNIQUE (note_id, grantee_team_id)
);

-- For "what is shared with me?". The unique constraints already serve lookups by note.
CREATE INDEX note_grants_user_idx ON note_grants (grantee_user_id);
CREATE INDEX note_grants_team_idx ON note_grants (grantee_team_id);
```

We use two nullable columns instead of a `grantee_type` and one ID, so that real foreign keys remove a grant along with its note, person or team.

## Rules

**Who can see a note:**

- its author, while they are in the note's team,
- members of the note's team, if its visibility is `team`,
- anyone it is granted to, and
- every current member of a team it is granted to.

**What each permission allows:**

| Action                    | Author | `edit` grant | `read` grant |
| ------------------------- | ------ | ------------ | ------------ |
| Read                      | Yes    | Yes          | Yes          |
| Edit title or body        | Yes    | Yes          | 403          |
| Change visibility         | Yes    | 403          | 403          |
| Delete                    | Yes    | 403          | 403          |
| See, add or remove grants | Yes    | 403          | 403          |

Someone with several grants gets the strongest one. Admins of the note's team keep the rights they have on team-visible notes, and get no access to a private note because it was granted to somebody else.

**Who can grant:** the author only, as with visibility today. To share with a team, the author must belong to it. Otherwise the endpoint would let anyone test which team IDs exist, or push notes at strangers.

## Visibility query

The rule for one note, with `$1` the note and `$2` the caller:

```sql
SELECT n.*
FROM notes n
WHERE n.id = $1
  AND (
    -- Today's rule: in the note's team, and either the author or the note is shared.
    (
      EXISTS (
        SELECT 1 FROM memberships m
        WHERE m.team_id = n.team_id AND m.user_id = $2
      )
      AND (n.author_id = $2 OR n.visibility = 'team')
    )
    -- New: granted to the caller, or to a team the caller is in now.
    OR EXISTS (
      SELECT 1 FROM note_grants g
      WHERE g.note_id = n.id
        AND (
          g.grantee_user_id = $2
          OR EXISTS (
            SELECT 1 FROM memberships m
            WHERE m.team_id = g.grantee_team_id AND m.user_id = $2
          )
        )
    )
  );
```

We use `EXISTS`, not joins, so a note reached through two grants appears once. Paging depends on that.

Listing what others shared with the caller starts from the grants, not from all notes:

```sql
SELECT n.*
FROM notes n
WHERE n.id IN (
    SELECT g.note_id FROM note_grants g WHERE g.grantee_user_id = $1
    UNION
    SELECT g.note_id
    FROM note_grants g
    JOIN memberships m ON m.team_id = g.grantee_team_id
    WHERE m.user_id = $1
  )
  AND n.author_id <> $1
  -- Leave out this line for the first page.
  AND (n.created_at, n.id) < ($2, $3)
ORDER BY n.created_at DESC, n.id DESC
LIMIT $4;
```

It has the same sort order as the team list, so the existing cursor works. The team list would also need the new `EXISTS`, so that a private note granted to a teammate shows up there.

## API changes

Someone outside the owning team gets a 404 from `/teams/{teamId}/notes`, and should. Grants therefore need routes outside the team:

| Endpoint                                  | Who                                | Purpose                                |
| ----------------------------------------- | ---------------------------------- | -------------------------------------- |
| `GET /shared-notes`                       | Anyone logged in                   | Notes others have granted to me, paged |
| `GET /notes/{noteId}`                     | Anyone who can see it              | Read, with an `ETag`                   |
| `PATCH /notes/{noteId}`                   | Author, team admin or `edit` grant | Edit, with `If-Match`                  |
| `GET /notes/{noteId}/grants`              | Author                             | See who has access                     |
| `POST /notes/{noteId}/grants`             | Author                             | Share with an `email` or a `teamId`    |
| `PATCH /notes/{noteId}/grants/{grantId}`  | Author                             | Switch between `read` and `edit`       |
| `DELETE /notes/{noteId}/grants/{grantId}` | Author                             | Stop sharing                           |

- Existing routes and responses do not change.
- The direct route loses the protection of having the team in the URL, so its query must carry the whole rule above. This is the riskiest part of the design.
- A note nobody granted you is a 404, as today.
- People outside the team would see the author's display name, and should not see the team's name or members.
- In code, `decideNoteAction` in `src/authz/policy.ts` would take the caller's strongest grant as another fact. Its three answers (allow, forbid, hide) stay the same.
- Changing or removing a grant would lock the note row, as edits do. An edit could then not slip through while access is being removed.

## Migration

1. Create the empty table and its indexes. No existing row changes, so today's notes behave exactly as before.
2. Release the code that reads grants.
3. Release the endpoints that create them.

The visibility flag stays. Turning it into grants would mean one row per note for the most common case, for no benefit. To back out, remove the endpoints and the extra condition, then drop the table.

## Tests it would need

- **Policy:** every combination of role, visibility, authorship and grant (none, `read`, `edit`).
- **Isolation:** two new kinds of user against every route: a person with a grant, and a member of a granted team. A grant on one note must reveal nothing else in the team.
- **Removal:** access ends on the next request after a grant is removed, or after someone leaves a granted team.
- **Cleanup:** grants disappear with their note, person or team.
- **Lists:** a note granted both directly and through a team appears once, also across pages. Search never finds a note that was not granted.
- **Races:** removing an `edit` grant during an edit, and creating the same grant twice at once.
- **Constraints:** the database refuses a grant with two grantees or none.

## Questions to settle first

- **What happens to grants when the author leaves the team?** Private notes are locked today when their author leaves. We would pause their grants as well, because nobody would be left who could remove them. The queries above would then also check that the author is still a member.
- **Should team admins see or block sharing outside the team?** Company notes could leave the team without anyone knowing. A team setting that turns outside sharing off is probably needed.
- **Should people accept a share first?** Without that, anyone who knows your email address can put notes in your list.

## Why not now

The requirement does not ask for it. Every read and search would become more complex, and the permission tests would multiply. We would rather build it once people ask, and know which kind of sharing they mean.
