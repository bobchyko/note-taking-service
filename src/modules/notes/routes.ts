/** Routes of the notes module. Stub: mounted in src/app.ts, endpoints to be added. */
import { Router } from 'express';
import type { AppDeps } from '../../deps.js';

/** Creates the notes router. */
export function createNotesRouter(_deps: AppDeps): Router {
  // mergeParams exposes :teamId, which belongs to the path this router is mounted at.
  return Router({ mergeParams: true });
}
