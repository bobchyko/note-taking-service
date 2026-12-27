/**
 * Runs the real server process (src/server.ts) against a real, empty Postgres database, the way
 * `docker compose up` does. The other suites call the Express app directly, so only this one covers
 * startup, migrations, seeding, listening on a port and shutting down.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../helpers/database.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const START_TIMEOUT_MS = 20_000;

interface RunningServer {
  url: string;
  /** Asks the server to stop, as Docker does, and returns its exit code. */
  stop: () => Promise<number | null>;
}

let database: TestDatabase;
/** Processes to kill if a test fails before stopping them. */
let processes: ChildProcess[];

beforeEach(async () => {
  processes = [];
  database = await createTestDatabase({ empty: true });
});

afterEach(async () => {
  for (const child of processes) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'exit');
    }
  }
  await database.drop();
});

/** Starts the server on a free port and waits until it reports that it is listening. */
async function startServer(): Promise<RunningServer> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: REPOSITORY_ROOT,
    // Only what the server needs, so settings in the developer's shell cannot affect the test.
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: database.url,
      PORT: '0',
      NODE_ENV: 'production',
      LOG_LEVEL: 'info',
      SEED_DEMO_DATA: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  processes.push(child);

  const output: string[] = [];
  child.stderr.on('data', (chunk: Buffer) => output.push(chunk.toString()));

  const port = await new Promise<number>((resolve, reject) => {
    const fail = (reason: string) => {
      clearTimeout(timer);
      reject(new Error(`${reason}. Output:\n${output.join('\n')}`));
    };
    const timer = setTimeout(() => {
      fail('The server did not start in time');
    }, START_TIMEOUT_MS);
    child.once('exit', (code) => {
      fail(`The server exited with code ${String(code)}`);
    });
    child.once('error', (error) => {
      fail(error.message);
    });
    // The server logs one JSON object per line. With PORT=0 the system picks the port, and this
    // log line is the only place it appears. Reading on also keeps the pipe from filling up.
    createInterface({ input: child.stdout }).on('line', (line) => {
      output.push(line);
      if (!line.includes('"Server listening"')) return;
      clearTimeout(timer);
      resolve((JSON.parse(line) as { address: { port: number } }).address.port);
    });
  });

  return {
    url: `http://127.0.0.1:${String(port)}`,
    stop: async () => {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const [code] = (await exited) as [number | null];
      return code;
    },
  };
}

/** Sends a JSON request over the network and checks the status. */
async function call(
  url: string,
  options: { method?: string; token?: string; body?: object; expected: number },
) {
  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body && { 'Content-Type': 'application/json' }),
      ...(options.token !== undefined && { Authorization: `Bearer ${options.token}` }),
    },
    ...(options.body && { body: JSON.stringify(options.body) }),
  });
  const text = await res.text();
  expect(res.status, `${url}: ${text}`).toBe(options.expected);
  return JSON.parse(text);
}

it('starts on an empty database, serves requests, and keeps the data across a restart', async () => {
  const account = { email: 'smoke@example.com', password: 'smoke-test-password' };

  const first = await startServer();
  await call(`${first.url}/healthz`, { expected: 200 });
  await call(`${first.url}/api/v1/auth/register`, {
    method: 'POST',
    body: { ...account, displayName: 'Smoke Test' },
    expected: 201,
  });
  const { token } = await call(`${first.url}/api/v1/auth/login`, {
    method: 'POST',
    body: account,
    expected: 200,
  });
  const team = await call(`${first.url}/api/v1/teams`, {
    method: 'POST',
    token,
    body: { name: 'Smoke Team' },
    expected: 201,
  });
  const note = await call(`${first.url}/api/v1/teams/${team.id}/notes`, {
    method: 'POST',
    token,
    body: { title: 'Survives', body: 'a restart' },
    expected: 201,
  });
  // Exit code 0 means it closed its connections itself, instead of being killed or timing out.
  expect(await first.stop()).toBe(0);

  // The second start migrates and seeds again, which must neither fail nor touch existing data.
  const second = await startServer();
  // The old token still works: sessions are stored in the database, not in memory (ADR 0008).
  const reread = await call(`${second.url}/api/v1/teams/${team.id}/notes/${note.id}`, {
    token,
    expected: 200,
  });
  expect(reread).toEqual(note);

  const demo = await call(`${second.url}/api/v1/auth/login`, {
    method: 'POST',
    body: { email: 'alice@example.com', password: 'demo-password-123' },
    expected: 200,
  });
  const demoTeams = await call(`${second.url}/api/v1/teams`, { token: demo.token, expected: 200 });
  // Exactly one: seeding twice created no duplicate.
  expect(demoTeams.items.map((item: { name: string }) => item.name)).toEqual(['Team Red']);
  expect(await second.stop()).toBe(0);
}, 60_000);
