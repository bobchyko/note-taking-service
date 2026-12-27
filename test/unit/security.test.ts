/** Protects how passwords and session tokens are stored (ADR 0008). */
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/security/password.js';
import { generateToken, hashToken } from '../../src/security/token.js';

describe('passwords', () => {
  it('accepts the right password and rejects a wrong one', async () => {
    const hash = await hashPassword('a long password');
    expect(await verifyPassword('a long password', hash)).toBe(true);
    expect(await verifyPassword('a long passwore', hash)).toBe(false);
  });

  it('salts each hash, so equal passwords cannot be spotted in the database', async () => {
    const [first, second] = await Promise.all([hashPassword('same'), hashPassword('same')]);
    expect(first).not.toBe(second);
    expect(first).not.toContain('same');
  });

  it('accepts the same accented character in either Unicode form', async () => {
    const hash = await hashPassword('caf\u00e9');
    expect(await verifyPassword('cafe\u0301', hash)).toBe(true);
  });

  it('rejects any password when there is no such user', async () => {
    expect(await verifyPassword('anything', undefined)).toBe(false);
  });

  it('fails loudly on a corrupt hash instead of reporting a wrong password', async () => {
    await expect(verifyPassword('anything', 'not-a-hash')).rejects.toThrow('Unrecognised');
  });
});

describe('tokens', () => {
  it('are random, URL-safe and carry 256 bits', () => {
    const token = generateToken();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(generateToken()).not.toBe(token);
  });

  it('are hashed with SHA-256', () => {
    // A published test vector, so a change of algorithm (which would end all sessions) is noticed.
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
