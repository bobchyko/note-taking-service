/**
 * Password hashing with scrypt, which is built into Node and so needs no native dependency.
 * Used by registration, login and the demo seed (ADR 0008).
 */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/**
 * Cost settings from the OWASP password storage guidance: N=2^15, r=8, p=3. That is about 32 MB
 * per hash, which slows an attacker down while a small server can still handle several logins at
 * once.
 */
const COST = { N: 2 ** 15, r: 8, p: 3 };
const SALT_BYTES = 16;
const KEY_BYTES = 32;

/**
 * Runs scrypt on Node's thread pool, so hashing does not block other requests. `promisify` is not
 * used because it loses the overload that accepts options.
 */
function deriveKey(password: string, salt: Buffer, cost: typeof COST): Promise<Buffer> {
  // Node refuses to use more than 32 MB by default, just under what these settings need.
  const options: ScryptOptions = { ...cost, maxmem: 256 * cost.N * cost.r };
  return new Promise((resolve, reject) => {
    // NFKC gives an accented character the same bytes whichever keyboard or system typed it.
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/**
 * Hashes a password for storage as `scrypt$N$r$p$salt$key`. The settings are stored with the hash
 * so they can be raised later without invalidating existing passwords.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt, COST);
  return [
    'scrypt',
    COST.N,
    COST.r,
    COST.p,
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

/**
 * Checks a password against a stored hash.
 *
 * Pass `undefined` when the email is unknown. The same amount of hashing still happens before the
 * answer is false, so response times do not reveal which emails are registered.
 */
export async function verifyPassword(
  password: string,
  storedHash: string | undefined,
): Promise<boolean> {
  if (storedHash === undefined) {
    await deriveKey(password, randomBytes(SALT_BYTES), COST);
    return false;
  }
  const [scheme, N, r, p, salt, key] = storedHash.split('$');
  if (scheme !== 'scrypt' || !salt || !key) {
    // Only this file writes hashes, so this means corrupt data, not a wrong password.
    throw new Error('Unrecognised password hash format');
  }
  const expected = Buffer.from(key, 'base64url');
  const actual = await deriveKey(password, Buffer.from(salt, 'base64url'), {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });
  // Constant-time comparison. It throws on different lengths, hence the check first.
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
