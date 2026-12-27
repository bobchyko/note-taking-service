/**
 * Rules of registration, login and logout. ADR 0008 explains why sessions are random tokens in the
 * database rather than JWTs.
 */
import { isUniqueViolation } from '../../db/errors.js';
import type { AppDeps } from '../../deps.js';
import { problems } from '../../http/problem.js';
import { hashPassword, verifyPassword } from '../../security/password.js';
import { generateToken, hashToken } from '../../security/token.js';
import {
  deleteExpiredSessions,
  deleteSession,
  findUserForLogin,
  insertSession,
  insertUser,
  type PublicUser,
} from './repository.js';
import type { LoginBody, RegisterBody } from './schemas.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Creates an account. It does not log the user in; that is a separate call. */
export async function register(
  { db }: Pick<AppDeps, 'db'>,
  { email, displayName, password }: RegisterBody,
): Promise<PublicUser> {
  const passwordHash = await hashPassword(password);
  try {
    return await insertUser(db, { email, displayName, passwordHash });
  } catch (error) {
    // The unique constraint decides, not a query beforehand: two simultaneous registrations could
    // both find the email free.
    if (isUniqueViolation(error, 'users_email_unique')) throw problems.emailTaken();
    throw error;
  }
}

export interface LoginResult {
  token: string;
  expiresAt: Date;
  user: PublicUser;
}

/**
 * Checks an email and password and starts a session.
 *
 * An unknown email and a wrong password must be indistinguishable, or this endpoint would tell
 * anyone which addresses have accounts. They get the same error, and verifyPassword does the same
 * hashing work when there is no stored hash, so response times do not differ noticeably either.
 */
export async function login(
  { db, config }: Pick<AppDeps, 'db' | 'config'>,
  { email, password }: LoginBody,
): Promise<LoginResult> {
  const account = await findUserForLogin(db, email);
  const passwordMatches = await verifyPassword(password, account?.passwordHash);
  if (!account || !passwordMatches) throw problems.invalidCredentials();

  const { user } = account;
  const now = new Date();
  // Expired sessions are already refused by requireAuth. Clearing them here only stops the table
  // from growing forever, without needing a scheduled job.
  await deleteExpiredSessions(db, user.id, now);

  const token = generateToken();
  const expiresAt = new Date(now.getTime() + config.sessionTtlDays * DAY_MS);
  await insertSession(db, { tokenHash: hashToken(token), userId: user.id, expiresAt });
  // The only moment the token itself exists on the server.
  return { token, expiresAt, user };
}

/** Ends the current session only, so logging out on one device leaves the others logged in. */
export async function logout({ db }: Pick<AppDeps, 'db'>, tokenHash: string): Promise<void> {
  await deleteSession(db, tokenHash);
}
