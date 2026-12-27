/**
 * Starts the application for a test file. Typical use:
 *
 *   let t: TestApp;
 *   beforeAll(async () => { t = await createTestApp(); });
 *   afterAll(() => t.close());
 *
 *   const alice = await createUser(t.db);
 *   const res = await t.as(alice).get('/teams');
 */
import type { Express } from 'express';
import request, { type Test } from 'supertest';
import { createApp } from '../../src/app.js';
import { loadConfig, type AppConfig } from '../../src/config.js';
import { createDatabase, type Database } from '../../src/db/client.js';
import type { AppDeps } from '../../src/deps.js';
import { API_PREFIX } from '../../src/http/openapi.js';
import { createLogger } from '../../src/logger.js';
import { createTestDatabase } from './database.js';

/** Sends requests to paths relative to /api/v1. Each method returns a supertest request. */
export interface ApiClient {
  get: (path: string) => Test;
  post: (path: string, body?: object) => Test;
  patch: (path: string, body?: object) => Test;
  delete: (path: string) => Test;
}

export interface TestApp {
  app: Express;
  db: Database;
  deps: AppDeps;
  /** A client that sends this user's bearer token. */
  as: (user: { token: string }) => ApiClient;
  /** A client that sends no credentials. */
  anonymous: ApiClient;
  /** Closes the connections and deletes the database. Call it in `afterAll`. */
  close: () => Promise<void>;
}

function createClient(app: Express, token?: string): ApiClient {
  const send = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object) => {
    const test = request(app)[method](API_PREFIX + path);
    if (token !== undefined) void test.set('Authorization', `Bearer ${token}`);
    if (body !== undefined) void test.send(body);
    return test;
  };
  return {
    get: (path) => send('get', path),
    post: (path, body) => send('post', path, body),
    patch: (path, body) => send('patch', path, body),
    delete: (path) => send('delete', path),
  };
}

/**
 * Builds the real app around a fresh database. `overrides` changes configuration, for example a
 * low rate limit. The default limit is high enough that no other test ever meets it.
 */
export async function createTestApp(overrides: Partial<AppConfig> = {}): Promise<TestApp> {
  const database = await createTestDatabase();
  const config: AppConfig = {
    ...loadConfig({
      DATABASE_URL: database.url,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      AUTH_RATE_LIMIT_MAX: '100000',
    }),
    ...overrides,
  };
  const { db, pool } = createDatabase(config.databaseUrl, {
    onIdleError: () => {
      // Expected if the database is dropped while a connection is idle.
    },
    maxConnections: 5,
  });
  const deps: AppDeps = { db, config, logger: createLogger(config.logLevel) };
  const app = createApp(deps);

  return {
    app,
    db,
    deps,
    as: (user) => createClient(app, user.token),
    anonymous: createClient(app),
    close: async () => {
      await pool.end();
      await database.drop();
    },
  };
}
