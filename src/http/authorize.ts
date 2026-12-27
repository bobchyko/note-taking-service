/**
 * Turns the answers of the permission policy (src/authz/policy.ts) into HTTP errors, so the policy
 * itself stays free of HTTP.
 */
import {
  canPerformTeamAction,
  decideNoteAction,
  type NoteAction,
  type NoteActor,
  type NoteFacts,
  type Role,
  type TeamAction,
} from '../authz/policy.js';
import { problems } from './problem.js';

/** Throws 403 unless the role may perform the team action. Call after validating the body. */
export function assertTeamAction(role: Role, action: TeamAction): void {
  if (!canPerformTeamAction(role, action)) {
    throw problems.forbidden('Only team admins can do this.');
  }
}

/**
 * Throws unless the user may perform the action on the note: 404 if they must not know the note
 * exists, 403 if they can see it but not do this.
 *
 * For a write, load the note with `FOR UPDATE` and call this inside the same transaction. Otherwise
 * the author could make the note private between the check and the write.
 */
export function assertNoteAction(actor: NoteActor, note: NoteFacts, action: NoteAction): void {
  const decision = decideNoteAction(actor, note, action);
  if (decision === 'hide') throw problems.notFound('Note');
  if (decision === 'forbid') {
    throw problems.forbidden(
      action === 'note:change-visibility'
        ? "Only the note's author can change who sees it."
        : "Only the note's author or a team admin can do this.",
    );
  }
}
