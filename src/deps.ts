/**
 * The dependencies every module receives.
 *
 * They are passed in explicitly rather than imported as singletons, so a test can build an app
 * around its own database without mocking anything.
 */
import type { Logger } from 'pino';
import type { AppConfig } from './config.js';
import type { Database } from './db/client.js';

export interface AppDeps {
  db: Database;
  config: AppConfig;
  logger: Logger;
}
