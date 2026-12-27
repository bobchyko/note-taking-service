/** Registration, login, logout and /me (ADR 0008), through the real app and database. */
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { sessions, users } from '../../src/db/schema.js';
import { createLogger } from '../../src/logger.js';
import { hashToken } from '../../src/security/token.js';
import { createTestApp, type TestApp } from '../helpers/app.js';
import { expectProblem } from '../helpers/assertions.js';
import { createSession, createUser, TEST_PASSWORD } from '../helpers/factories.js';

const DAY_MS = 24 * 60 * 60 * 1000;

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

const validRegistration = {
  email: 'new@example.com',
  displayName: 'New User',
  password: 'twelve-chars',
};

describe('POST /auth/register', () => {
  const register = (body: object) => t.anonymous.post('/auth/register', body);

  it('creates a user, and returns only the public fields', async () => {
    const res = await register({
      email: 'Grace@Example.com',
      displayName: '  Grace  ',
      password: 'a-long-passphrase',
    });
    expect(res.status).toBe(201);
    // toEqual fails on extra fields, so this also proves that no password or hash comes back.
    expect(res.body).toEqual({
      id: expect.any(String),
      email: 'grace@example.com',
      displayName: 'Grace',
      createdAt: expect.any(String),
    });

    const [row] = await t.db.select().from(users).where(eq(users.id, res.body.id));
    expect(row?.passwordHash).toMatch(/^scrypt\$/);
    expect(JSON.stringify(row)).not.toContain('a-long-passphrase');
  });

  it('does not log the user in', async () => {
    const res = await register({ ...validRegistration, email: 'nosession@example.com' });
    expect(await t.db.$count(sessions, eq(sessions.userId, res.body.id))).toBe(0);
  });

  it.each([
    ['email', { email: 'not-an-email' }],
    ['email', { email: undefined }],
    ['displayName', { displayName: '   ' }],
    ['displayName', { displayName: 'x'.repeat(101) }],
    ['password', { password: 'eleven-char' }],
    ['password', { password: 'x'.repeat(129) }],
    ['password', { password: 123456789012 }],
  ])('rejects an invalid %s: %j', async (path, change) => {
    const res = await register({ ...validRegistration, ...change });
    expectProblem(res, 400, 'VALIDATION_ERROR');
    expect(res.body.errors).toEqual([{ path, message: expect.any(String) }]);
  });

  it('accepts passwords at both length limits', async () => {
    for (const length of [12, 128]) {
      const email = `length-${String(length)}@example.com`;
      const password = 'x'.repeat(length);
      expect((await register({ ...validRegistration, email, password })).status).toBe(201);
      expect((await t.anonymous.post('/auth/login', { email, password })).status).toBe(200);
    }
  });

  it('rejects unknown fields, malformed JSON and a missing body', async () => {
    expectProblem(await register({ ...validRegistration, role: 'admin' }), 400, 'VALIDATION_ERROR');
    expectProblem(
      await t.anonymous.post('/auth/register').type('json').send('{"email":'),
      400,
      'VALIDATION_ERROR',
    );
    expectProblem(await t.anonymous.post('/auth/register'), 400, 'VALIDATION_ERROR');
  });

  it('refuses an email that is taken, ignoring case', async () => {
    await createUser(t.db, { email: 'taken@example.com' });
    const res = await register({ ...validRegistration, email: 'TAKEN@example.com' });
    expectProblem(res, 409, 'EMAIL_TAKEN');
  });

  it('lets only one of two simultaneous registrations win', async () => {
    const body = { ...validRegistration, email: 'race@example.com' };
    const results = await Promise.all([register(body), register(body)]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
  });
});

describe('POST /auth/login', () => {
  const login = (email: string, password: string) =>
    t.anonymous.post('/auth/login', { email, password });

  it('returns a token that works, and the public user', async () => {
    const user = await createUser(t.db, { email: 'login@example.com', displayName: 'Lin' });
    const res = await login('LOGIN@example.com', TEST_PASSWORD);
    expect(res.status).toBe(200);
    const publicUser = {
      id: user.id,
      email: 'login@example.com',
      displayName: 'Lin',
      createdAt: user.createdAt.toISOString(),
    };
    expect(res.body).toEqual({
      token: expect.stringMatching(/^[\w-]{43}$/),
      expiresAt: expect.any(String),
      user: publicUser,
    });
    // Tokens must not be stored by a browser or proxy on the way.
    expect(res.headers['cache-control']).toBe('no-store');

    const me = await t.as({ token: res.body.token }).get('/me');
    expect(me.body).toEqual(publicUser);
  });

  it('stores only a hash of the token, with the configured lifetime', async () => {
    const user = await createUser(t.db);
    const before = Date.now();
    const { token, expiresAt } = (await login(user.email, TEST_PASSWORD)).body;
    const after = Date.now();

    const rows = await t.db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(JSON.stringify(rows)).not.toContain(token);
    const session = rows.find((row) => row.tokenHash === hashToken(token));
    expect(session?.expiresAt.toISOString()).toBe(expiresAt);

    const lifetime = t.deps.config.sessionTtlDays * DAY_MS;
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(before + lifetime);
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(after + lifetime);
  });

  it('gives the same answer for an unknown email and a wrong password', async () => {
    const user = await createUser(t.db);
    const wrongPassword = await login(user.email, 'wrong-password');
    const unknownEmail = await login('nobody@example.com', 'wrong-password');
    expectProblem(wrongPassword, 401, 'INVALID_CREDENTIALS');
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body).toEqual(wrongPassword.body);
    expect(unknownEmail.headers['www-authenticate']).toBe(
      wrongPassword.headers['www-authenticate'],
    );
  });

  it('treats a password that is too short to exist as a wrong one', async () => {
    const user = await createUser(t.db);
    expectProblem(await login(user.email, 'short'), 401, 'INVALID_CREDENTIALS');
  });

  it('rejects invalid input', async () => {
    expectProblem(await login('not-an-email', 'x'), 400, 'VALIDATION_ERROR');
    expectProblem(await login('a@example.com', ''), 400, 'VALIDATION_ERROR');
    expectProblem(await t.anonymous.post('/auth/login'), 400, 'VALIDATION_ERROR');
  });

  it('clears the expired sessions of that user, and nothing else', async () => {
    const expiresAt = new Date(Date.now() - 1000);
    const user = await createUser(t.db);
    const other = await createUser(t.db);
    const expired = await createSession(t.db, user.id, { expiresAt });
    const othersExpired = await createSession(t.db, other.id, { expiresAt });
    const count = (token: string) =>
      t.db.$count(sessions, eq(sessions.tokenHash, hashToken(token)));

    await login(user.email, TEST_PASSWORD);

    expect(await count(expired)).toBe(0);
    expect(await count(user.token)).toBe(1);
    expect(await count(othersExpired)).toBe(1);
  });
});

describe('POST /auth/logout', () => {
  it('revokes the token at once and leaves other sessions alone', async () => {
    const user = await createUser(t.db);
    const otherDevice = await createSession(t.db, user.id);

    const res = await t.as(user).post('/auth/logout');
    expect(res.status).toBe(204);
    expect(res.text).toBe('');

    expectProblem(await t.as(user).get('/me'), 401, 'UNAUTHENTICATED');
    expectProblem(await t.as(user).post('/auth/logout'), 401, 'UNAUTHENTICATED');
    expect((await t.as({ token: otherDevice }).get('/me')).status).toBe(200);
  });

  it('needs a token', async () => {
    expectProblem(await t.anonymous.post('/auth/logout'), 401, 'UNAUTHENTICATED');
  });
});

describe('GET /me', () => {
  it('returns the caller without the password hash or token hash', async () => {
    const user = await createUser(t.db, { displayName: 'Mia' });
    const res = await t.as(user).get('/me');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: user.id,
      email: user.email,
      displayName: 'Mia',
      createdAt: user.createdAt.toISOString(),
    });
  });

  it('refuses missing, unknown and expired tokens', async () => {
    const user = await createUser(t.db);
    const expired = await createSession(t.db, user.id, { expiresAt: new Date(Date.now() - 1) });
    expectProblem(await t.anonymous.get('/me'), 401, 'UNAUTHENTICATED');
    expectProblem(await t.as({ token: 'unknown' }).get('/me'), 401, 'UNAUTHENTICATED');
    expectProblem(await t.as({ token: expired }).get('/me'), 401, 'UNAUTHENTICATED');
  });
});

describe('rate limiting', () => {
  // Each test builds its own app, because the counters belong to the app and would carry over.
  const limitedApp = () =>
    createApp({
      ...t.deps,
      config: { ...t.deps.config, authRateLimit: { max: 2, windowMs: 60_000 } },
    });

  it('blocks logins after repeated failures, even with the right password', async () => {
    const app = limitedApp();
    const user = await createUser(t.db);
    const login = (password: string) =>
      request(app).post('/api/v1/auth/login').send({ email: user.email, password });

    // Successful logins are not counted: three of them already exceed the limit of two.
    for (let i = 0; i < 3; i++) expect((await login(TEST_PASSWORD)).status).toBe(200);

    expectProblem(await login('wrong-password'), 401, 'INVALID_CREDENTIALS');
    expectProblem(await login('wrong-password'), 401, 'INVALID_CREDENTIALS');
    expectProblem(await login(TEST_PASSWORD), 429, 'RATE_LIMITED');

    // Registration has its own counter, and an existing session is not affected.
    const register = await request(app)
      .post('/api/v1/auth/register')
      .send({ ...validRegistration, email: 'own-counter@example.com' });
    expect(register.status).toBe(201);
    const me = await request(app).get('/api/v1/me').set('Authorization', `Bearer ${user.token}`);
    expect(me.status).toBe(200);
  });

  it('limits registrations, including successful ones', async () => {
    const app = limitedApp();
    const register = (email: string) =>
      request(app)
        .post('/api/v1/auth/register')
        .send({ ...validRegistration, email });
    expect((await register('limit-1@example.com')).status).toBe(201);
    expect((await register('limit-2@example.com')).status).toBe(201);
    expectProblem(await register('limit-3@example.com'), 429, 'RATE_LIMITED');
  });
});

describe('logs', () => {
  it('never contain a password, a token, their hashes or search text', async () => {
    let output = '';
    const logger = createLogger('trace', {
      write: (line: string) => {
        output += line;
      },
    });
    const app = createApp({ ...t.deps, logger });
    const credentials = { email: 'logged@example.com', password: 'secret-passphrase' };

    await request(app)
      .post('/api/v1/auth/register')
      .send({ ...credentials, displayName: 'Logged' });
    const res = await request(app).post('/api/v1/auth/login').send(credentials);
    const token = res.body.token as string;
    await request(app).get('/api/v1/me').set('Authorization', `Bearer ${token}`);
    // Logging happens for every route alike, so any path will do to carry a query string.
    await request(app).get('/api/v1/teams?q=private-search-text');

    // Guards against passing only because nothing was logged.
    expect(output).toContain('/api/v1/me');
    expect(output).toContain('/api/v1/teams');
    const secrets = [credentials.password, token, hashToken(token), 'scrypt$'];
    for (const secret of [...secrets, 'private-search-text']) {
      expect(output).not.toContain(secret);
    }
  });
});
