/**
 * Entry point: reads configuration, prepares the database, starts listening, and shuts down
 * cleanly. All request handling lives in app.ts.
 */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/client.js';
import { migrateDatabase } from './db/migrate.js';
import { seedDemoData } from './db/seed.js';
import type { AppDeps } from './deps.js';
import { createLogger } from './logger.js';

/** How long open requests get to finish before the process exits anyway. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

const config = loadConfig(process.env);
const logger = createLogger(config.logLevel);
const { db, pool } = createDatabase(config.databaseUrl, {
  onIdleError: (error) => {
    logger.error({ err: error }, 'Lost an idle database connection');
  },
});
const deps: AppDeps = { db, config, logger };

try {
  // The schema has to be current before the first request arrives.
  await migrateDatabase(pool);
  if (config.seedDemoData) {
    await seedDemoData(deps);
    logger.info('Demo data is ready');
  }

  const server = createServer(createApp(deps));
  server.listen(config.port);
  // Rejects if the server emits an error first, for example when the port is taken.
  await once(server, 'listening');
  logger.info({ address: server.address() }, 'Server listening');

  /** Stops accepting connections, lets running requests finish, then closes the pool. */
  const shutDown = (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    // `unref` keeps this timer from holding the process open once everything else is done.
    setTimeout(() => {
      logger.error('Shutdown timed out');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    server.close(() => {
      void pool.end();
    });
  };
  process.once('SIGTERM', shutDown);
  process.once('SIGINT', shutDown);
} catch (error) {
  logger.fatal({ err: error }, 'Failed to start');
  // Setting exitCode, unlike calling exit(), lets the log line be written first.
  process.exitCode = 1;
  await pool.end();
}
