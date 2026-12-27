/** Protects the HTTP building blocks every module relies on: cursors, ETags and error mapping. */
import { DrizzleQueryError } from 'drizzle-orm/errors';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { isForeignKeyViolation, isUniqueViolation } from '../../src/db/errors.js';
import { assertNoteAction, assertTeamAction } from '../../src/http/authorize.js';
import { decodeCursor, encodeCursor } from '../../src/http/cursor.js';
import { toProblem } from '../../src/http/error-handler.js';
import { assertIfMatch, formatEtag } from '../../src/http/etag.js';
import { problems } from '../../src/http/problem.js';
import { createLogger } from '../../src/logger.js';

/** Builds an error the way it reaches us: a Postgres error wrapped by Drizzle. */
function databaseError(code: string, constraint?: string): DrizzleQueryError {
  const cause = new pg.DatabaseError('database message', 0, 'error');
  cause.code = code;
  cause.constraint = constraint;
  cause.detail = 'Key (email)=(secret@example.com) already exists.';
  return new DrizzleQueryError('insert into notes values ($1)', ['secret note text'], cause);
}

describe('cursors', () => {
  const cursor = {
    createdAt: new Date('2026-01-02T03:04:05.678Z'),
    id: '3f0c2b8e-6a52-4c0e-9d5b-2f6f3f1f7a10',
  };
  const encodeRaw = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

  it('survive a round trip to the millisecond', () => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it.each([
    ['empty', ''],
    ['not base64', '%%%'],
    ['not JSON', Buffer.from('hello').toString('base64url')],
    ['wrong shape', encodeRaw({ id: cursor.id })],
    ['bad date', encodeRaw(['yesterday', cursor.id])],
    ['a year Postgres rejects', encodeRaw(['0000-01-01T00:00:00.000Z', cursor.id])],
    ['bad id', encodeRaw([cursor.createdAt.toISOString(), "' or 1=1"])],
  ])('are rejected with INVALID_CURSOR when %s', (_name, value) => {
    expect(() => decodeCursor(value)).toThrow(
      expect.objectContaining({ status: 400, code: 'INVALID_CURSOR' }),
    );
  });
});

describe('If-Match', () => {
  it.each([formatEtag(3), ' "3" ', '"2", "3"'])('accepts %s for version 3', (header) => {
    expect(() => {
      assertIfMatch(header, 3);
    }).not.toThrow();
  });

  it.each([
    [undefined, 428],
    ['', 428],
    // "Any version" would allow the blind overwrite that the check exists to prevent.
    ['*', 428],
    ['"2"', 412],
    ['3', 412],
    // Weak tags never match in If-Match (RFC 9110).
    ['W/"3"', 412],
  ])('rejects %s for version 3 with %i', (header, status) => {
    expect(() => {
      assertIfMatch(header, 3);
    }).toThrow(expect.objectContaining({ status }));
  });
});

describe('turning policy decisions into errors', () => {
  const member = { userId: 'me', role: 'member' } as const;

  it('lets allowed actions through', () => {
    expect(() => {
      assertTeamAction('admin', 'team:delete');
      assertNoteAction(member, { authorId: 'me', visibility: 'private' }, 'note:edit');
    }).not.toThrow();
  });

  it('answers 403 for an action the role does not have', () => {
    expect(() => {
      assertTeamAction('member', 'team:delete');
    }).toThrow(expect.objectContaining({ status: 403, code: 'FORBIDDEN' }));
  });

  it.each([
    // 404 for a hidden note, because 403 would confirm that it exists.
    ['private', 'note:edit', 404],
    ['team', 'note:edit', 403],
    ['team', 'note:change-visibility', 403],
  ] as const)("on somebody else's %s note, %s gives %i", (visibility, action, status) => {
    expect(() => {
      assertNoteAction(member, { authorId: 'someone-else', visibility }, action);
    }).toThrow(expect.objectContaining({ status }));
  });
});

describe('error mapping', () => {
  it('recognises constraint violations through the Drizzle wrapper', () => {
    const duplicate = databaseError('23505', 'users_email_unique');
    expect(isUniqueViolation(duplicate)).toBe(true);
    expect(isUniqueViolation(duplicate, 'users_email_unique')).toBe(true);
    expect(isUniqueViolation(duplicate, 'another_constraint')).toBe(false);
    expect(isForeignKeyViolation(duplicate)).toBe(false);
    expect(isForeignKeyViolation(databaseError('23503'))).toBe(true);
  });

  it('passes problems through unchanged', () => {
    const problem = problems.lastAdmin();
    expect(toProblem(problem)).toBe(problem);
  });

  it.each([
    [{ type: 'entity.parse.failed', status: 400 }, 400, 'VALIDATION_ERROR'],
    [{ type: 'entity.too.large', status: 413 }, 413, 'PAYLOAD_TOO_LARGE'],
    [{ type: 'charset.unsupported', status: 415 }, 400, 'VALIDATION_ERROR'],
    [databaseError('22021'), 400, 'VALIDATION_ERROR'],
    ['a thrown string', 500, 'INTERNAL_ERROR'],
  ])('maps %o to %i %s', (error, status, code) => {
    expect(toProblem(error)).toMatchObject({ status, code });
  });

  it('never shows internal details to the client', () => {
    const body = JSON.stringify(toProblem(databaseError('42P01')).toBody());
    expect(body).toContain('INTERNAL_ERROR');
    expect(body).not.toMatch(/insert|secret|database message/);
  });
});

describe('logging', () => {
  /** Logs one entry and returns the text that was written. */
  function capture(entry: object): string {
    let output = '';
    createLogger('info', { write: (line) => (output += line) }).info(entry);
    return output;
  }

  it('keeps bearer tokens out of the logs', () => {
    const output = capture({ req: { headers: { authorization: 'Bearer secret' } } });
    expect(output).toContain('[Redacted]');
    expect(output).not.toContain('secret');
  });

  it('logs a failed query without the user data in it', () => {
    const error = databaseError('23505', 'users_email_unique');
    // Both ways of logging an error. Neither passes a message, which is the case that could leak.
    for (const output of [capture({ err: error }), capture(error)]) {
      expect(output).toContain('users_email_unique');
      expect(output).not.toContain('secret');
    }
  });
});
