/**
 * Session tokens (ADR 0008): random strings with no meaning of their own. The client keeps the
 * token and the database keeps only its hash.
 */
import { createHash, randomBytes } from 'node:crypto';

/** Creates a new bearer token: 256 random bits, as 43 URL-safe characters. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Hashes a token for storage and lookup.
 *
 * A fast, unsalted hash is right here although it would be wrong for passwords: a random 256-bit
 * token cannot be guessed, and every request needs to look its hash up by equality.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
