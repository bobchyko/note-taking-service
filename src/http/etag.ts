/**
 * ETag and If-Match helpers, which stop one person's edit from silently overwriting another's
 * (ADR 0010). A note's ETag is its version number in quotes, such as `"3"`.
 */
import { problems } from './problem.js';

/** Formats a version as a strong ETag. */
export function formatEtag(version: number): string {
  return `"${String(version)}"`;
}

/**
 * Checks an If-Match header against the current version.
 *
 * - Missing: 428. `*` counts as missing, because it means "whatever the version is", which is the
 *   blind overwrite this check exists to prevent.
 * - No match: 412. That includes weak tags (`W/"3"`), which HTTP says never match in If-Match.
 *
 * Call it last, after the 404 and 403 checks and with the note row locked. Any earlier and a 428
 * would reveal that a hidden note exists; without the lock the version could change afterwards.
 */
export function assertIfMatch(header: string | undefined, currentVersion: number): void {
  const value = header?.trim();
  if (!value || value === '*') throw problems.preconditionRequired();
  // The header may list several tags, of which any may match.
  const tags = value.split(',').map((tag) => tag.trim());
  if (!tags.includes(formatEtag(currentVersion))) throw problems.preconditionFailed();
}
