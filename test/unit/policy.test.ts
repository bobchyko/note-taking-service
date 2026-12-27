/**
 * Protects the permission policy (ADR 0009). The expected results are written out in full, not
 * computed, so that the tables can be read as the specification and any change to a rule shows up
 * here.
 */
import { describe, expect, it } from 'vitest';
import {
  canPerformTeamAction,
  canRemoveMember,
  canViewNote,
  canViewNoteVersion,
  decideNoteAction,
  NOTE_ACTIONS,
  ROLES,
  TEAM_ACTIONS,
  VISIBILITIES,
  type NoteAction,
  type NoteDecision,
  type Role,
  type TeamAction,
  type Visibility,
  versionVisibility,
} from '../../src/authz/policy.js';

describe('team actions', () => {
  // [action, admin, member]
  const table: [TeamAction, boolean, boolean][] = [
    ['team:view', true, true],
    ['team:update', true, false],
    ['team:delete', true, false],
    ['member:list', true, true],
    ['member:add', true, false],
    ['member:change-role', true, false],
    ['note:list', true, true],
    ['note:create', true, true],
    ['audit:list', true, false],
  ];

  it.each(table)('%s: admin %s, member %s', (action, admin, member) => {
    expect(canPerformTeamAction('admin', action)).toBe(admin);
    expect(canPerformTeamAction('member', action)).toBe(member);
  });

  it('covers every team action', () => {
    expect(table.map(([action]) => action).sort()).toEqual([...TEAM_ACTIONS].sort());
  });
});

describe('removing a member', () => {
  it.each<[Role, boolean, boolean]>([
    ['admin', false, true],
    ['admin', true, true],
    ['member', true, true],
    ['member', false, false],
  ])('%s, removing self: %s, allowed: %s', (role, isSelf, allowed) => {
    expect(canRemoveMember(role, isSelf)).toBe(allowed);
  });
});

describe('note actions', () => {
  type Relation = 'author' | 'other';
  // [role, relation to the note, visibility, view, edit, change visibility, delete]
  const table: [
    Role,
    Relation,
    Visibility,
    NoteDecision,
    NoteDecision,
    NoteDecision,
    NoteDecision,
  ][] = [
    // Authors control their own notes, whatever their role.
    ['admin', 'author', 'private', 'allow', 'allow', 'allow', 'allow'],
    ['admin', 'author', 'team', 'allow', 'allow', 'allow', 'allow'],
    ['member', 'author', 'private', 'allow', 'allow', 'allow', 'allow'],
    ['member', 'author', 'team', 'allow', 'allow', 'allow', 'allow'],
    // Somebody else's private note does not exist as far as anyone can tell, admins included.
    ['admin', 'other', 'private', 'hide', 'hide', 'hide', 'hide'],
    ['member', 'other', 'private', 'hide', 'hide', 'hide', 'hide'],
    // Shared notes: everyone reads, admins also edit and delete, only the author re-shares.
    ['admin', 'other', 'team', 'allow', 'allow', 'forbid', 'allow'],
    ['member', 'other', 'team', 'allow', 'forbid', 'forbid', 'forbid'],
  ];

  const cases = table.flatMap(([role, relation, visibility, view, edit, change, remove]) =>
    (
      [
        ['note:view', view],
        ['note:edit', edit],
        ['note:change-visibility', change],
        ['note:delete', remove],
      ] satisfies [NoteAction, NoteDecision][]
    ).map(([action, expected]) => ({ role, relation, visibility, action, expected })),
  );

  it.each(cases)(
    '$role, $relation, $visibility note, $action: $expected',
    ({ role, relation, visibility, action, expected }) => {
      const actor = { userId: 'me', role };
      const note = { authorId: relation === 'author' ? 'me' : 'someone-else', visibility };
      expect(decideNoteAction(actor, note, action)).toBe(expected);
      // "Can view" and "is hidden" must be exact opposites for every action.
      expect(canViewNote(actor, note)).toBe(expected !== 'hide');
    },
  );

  it('covers every combination', () => {
    const unique = new Set(
      cases.map((c) => [c.role, c.relation, c.visibility, c.action].join('/')),
    );
    expect(unique.size).toBe(ROLES.length * 2 * VISIBILITIES.length * NOTE_ACTIONS.length);
  });
});

describe('versions of a note', () => {
  // [role, relation, visibility of the note now, visibility of the version, may see the version]
  const table: [Role, 'author' | 'other', Visibility, Visibility, boolean][] = [
    // Authors see their whole history.
    ['admin', 'author', 'private', 'private', true],
    ['admin', 'author', 'private', 'team', true],
    ['admin', 'author', 'team', 'private', true],
    ['admin', 'author', 'team', 'team', true],
    ['member', 'author', 'private', 'private', true],
    ['member', 'author', 'private', 'team', true],
    ['member', 'author', 'team', 'private', true],
    ['member', 'author', 'team', 'team', true],
    // Everyone else, admins included: only a shared version of a note that is still shared.
    ['admin', 'other', 'private', 'private', false],
    ['admin', 'other', 'private', 'team', false],
    ['admin', 'other', 'team', 'private', false],
    ['admin', 'other', 'team', 'team', true],
    ['member', 'other', 'private', 'private', false],
    ['member', 'other', 'private', 'team', false],
    ['member', 'other', 'team', 'private', false],
    ['member', 'other', 'team', 'team', true],
  ];

  it.each(table)('%s, %s, %s note, %s version: %s', (role, relation, now, then, visible) => {
    const note = { authorId: relation === 'author' ? 'me' : 'someone-else', visibility: now };
    expect(canViewNoteVersion({ userId: 'me', role }, note, { visibility: then })).toBe(visible);
  });

  it('covers every combination', () => {
    const unique = new Set(table.map((row) => row.slice(0, 4).join('/')));
    expect(unique.size).toBe(ROLES.length * 2 * VISIBILITIES.length ** 2);
  });

  it.each<[Visibility, Visibility, Visibility]>([
    ['private', 'private', 'private'],
    ['private', 'team', 'private'],
    ['team', 'private', 'private'],
    ['team', 'team', 'team'],
  ])('a %s note with a %s version counts as %s', (now, then, effective) => {
    expect(versionVisibility({ visibility: now }, { visibility: then })).toBe(effective);
  });
});
