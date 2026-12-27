/**
 * The permission policy: every rule about who may do what, as pure functions (ADR 0009).
 *
 * Nothing here touches Express or the database, so the whole policy fits on one screen and is
 * tested exhaustively in test/unit/policy.test.ts. Services load the facts, ask this file, and
 * act on the answer (src/http/authorize.ts turns it into an HTTP error).
 *
 * All rules assume the user is a member of the team. requireMembership checks that first and
 * answers 404 to everyone else.
 */

export const ROLES = ['admin', 'member'] as const;
export type Role = (typeof ROLES)[number];

export const VISIBILITIES = ['private', 'team'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** Actions on a team that depend only on the user's role. */
export const TEAM_ACTIONS = [
  'team:view',
  'team:update',
  'team:delete',
  'member:list',
  'member:add',
  'member:change-role',
  'note:list',
  'note:create',
  'audit:list',
] as const;
export type TeamAction = (typeof TEAM_ACTIONS)[number];

/** What plain members may do. Admins may do everything in TEAM_ACTIONS. */
const MEMBER_ACTIONS: ReadonlySet<TeamAction> = new Set<TeamAction>([
  'team:view',
  'member:list',
  'note:list',
  'note:create',
]);

/** Whether a role may perform a team-level action. */
export function canPerformTeamAction(role: Role, action: TeamAction): boolean {
  return role === 'admin' || MEMBER_ACTIONS.has(action);
}

/**
 * Whether a user may remove a membership. Admins may remove anyone, and everyone may leave.
 *
 * This does not cover the "a team keeps at least one admin" rule, which depends on the other
 * members and so has to be checked in the database, inside a transaction.
 */
export function canRemoveMember(role: Role, isSelf: boolean): boolean {
  return role === 'admin' || isSelf;
}

/** Actions on one existing note. */
export const NOTE_ACTIONS = [
  'note:view',
  'note:edit',
  'note:change-visibility',
  'note:delete',
] as const;
export type NoteAction = (typeof NOTE_ACTIONS)[number];

/** The user asking, with their role in the note's team. */
export interface NoteActor {
  userId: string;
  role: Role;
}

/** The parts of a note that decide access. */
export interface NoteFacts {
  authorId: string;
  visibility: Visibility;
}

/**
 * The outcome of a note check:
 * - `allow`: go ahead.
 * - `forbid`: the user can see the note but not do this, so 403 is honest.
 * - `hide`: the user must not learn that the note exists, so the answer is 404.
 */
export type NoteDecision = 'allow' | 'forbid' | 'hide';

/**
 * Whether a team member can see a note: it is theirs, or it is shared with the team.
 *
 * Admins get no exception, because private has to mean private from them too. The list and search
 * queries express this same rule in SQL (src/modules/notes/repository.ts); keep the two in step.
 */
export function canViewNote(actor: NoteActor, note: NoteFacts): boolean {
  return note.authorId === actor.userId || note.visibility === 'team';
}

/**
 * Who a stored version of a note is open to right now (ADR 0013): the team only if the version was
 * shared AND the note still is. In every other case it is private to the author.
 *
 * - An old private version stays private when the note is shared later. Sharing publishes what the
 *   note says now, not the drafts before it.
 * - An old shared version becomes private when the note is un-shared, like the note itself.
 *
 * The audit log records this value too, so that admins see an event about a version only if they
 * could see that version.
 */
export function versionVisibility(
  note: Pick<NoteFacts, 'visibility'>,
  version: Pick<NoteFacts, 'visibility'>,
): Visibility {
  return note.visibility === 'team' && version.visibility === 'team' ? 'team' : 'private';
}

/**
 * Whether a team member can see one version of a note. Authors see all of theirs. As with notes,
 * admins get no exception, and a hidden version must look exactly like one that does not exist.
 *
 * Restoring a version needs this as well as `note:edit` on the note. The list of versions expresses
 * the same rule in SQL (`versionVisibleTo` in src/modules/notes/repository.ts); keep them in step.
 */
export function canViewNoteVersion(
  actor: NoteActor,
  note: NoteFacts,
  version: Pick<NoteFacts, 'visibility'>,
): boolean {
  return canViewNote(actor, {
    authorId: note.authorId,
    visibility: versionVisibility(note, version),
  });
}

/** Decides whether a team member may perform an action on a note. */
export function decideNoteAction(
  actor: NoteActor,
  note: NoteFacts,
  action: NoteAction,
): NoteDecision {
  // Visibility comes first: for a hidden note even "forbidden" would reveal that it exists.
  if (!canViewNote(actor, note)) return 'hide';
  if (note.authorId === actor.userId) return 'allow';

  // From here on the note is shared with the team and was written by somebody else.
  switch (action) {
    case 'note:view':
      return 'allow';
    case 'note:edit':
    case 'note:delete':
      return actor.role === 'admin' ? 'allow' : 'forbid';
    case 'note:change-visibility':
      // Author only, admins included: whoever wrote the note decides who may read it.
      return 'forbid';
  }
}
