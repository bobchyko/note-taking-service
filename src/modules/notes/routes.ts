/**
 * Routes of the notes module, mounted at /api/v1/teams/:teamId/notes in src/app.ts.
 *
 * Handlers only translate between HTTP and the service. The order of the middleware is the order of
 * the errors a client can get: 401 without a login, 400 for a malformed ID, 404 for outsiders, and
 * only then anything about the request body or the note (ADR 0006).
 */
import { Router, type Response } from 'express';
import type { AppDeps } from '../../deps.js';
import { formatEtag } from '../../http/etag.js';
import { API_PREFIX } from '../../http/openapi.js';
import { getAuth, requireAuth } from '../../http/require-auth.js';
import { getMembership, requireMembership } from '../../http/require-membership.js';
import { jsonBody, parseBody, parseQuery, uuidParam, versionParam } from '../../http/validate.js';
import {
  createNoteSchema,
  listNotesQuerySchema,
  listNoteVersionsQuerySchema,
  updateNoteSchema,
  type NoteResponse,
} from './schemas.js';
import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  updateNote,
  type TeamCaller,
} from './service.js';
import { getNoteVersion, listNoteVersions, restoreNoteVersion } from './version-service.js';

/** Collects what the two access middlewares found out about the caller. */
function getCaller(res: Response): TeamCaller {
  const { team, role } = getMembership(res);
  const { user } = getAuth(res);
  return { teamId: team.id, role, user: { id: user.id, displayName: user.displayName } };
}

/** Sends a note with its ETag, which the client returns in If-Match to edit it (ADR 0010). */
function sendNote(res: Response, note: NoteResponse): void {
  res.set('ETag', formatEtag(note.version)).json(note);
}

/** Creates the notes router. Express 5 passes errors from async handlers to the error handler. */
export function createNotesRouter(deps: AppDeps): Router {
  // mergeParams exposes :teamId, which belongs to the path this router is mounted at.
  const router = Router({ mergeParams: true });
  const auth = requireAuth(deps);
  const membership = requireMembership(deps);

  router.post('/', auth, membership, jsonBody, async (req, res) => {
    const input = parseBody(req, createNoteSchema);
    const note = await createNote(deps.db, getCaller(res), input);
    res.status(201).location(`${API_PREFIX}/teams/${note.teamId}/notes/${note.id}`);
    sendNote(res, note);
  });

  router.get('/', auth, membership, async (req, res) => {
    const query = parseQuery(req, listNotesQuerySchema);
    res.json(await listNotes(deps.db, getCaller(res), query));
  });

  router.get('/:noteId', auth, membership, async (req, res) => {
    sendNote(res, await getNote(deps.db, getCaller(res), uuidParam(req, 'noteId')));
  });

  router.patch('/:noteId', auth, membership, jsonBody, async (req, res) => {
    const noteId = uuidParam(req, 'noteId');
    const changes = parseBody(req, updateNoteSchema);
    // Passed on unchecked: the service may only look at it once the note is known to be visible.
    const ifMatch = req.get('If-Match');
    sendNote(res, await updateNote(deps.db, getCaller(res), noteId, changes, ifMatch));
  });

  router.delete('/:noteId', auth, membership, async (req, res) => {
    await deleteNote(deps.db, getCaller(res), uuidParam(req, 'noteId'));
    res.status(204).end();
  });

  router.get('/:noteId/versions', auth, membership, async (req, res) => {
    const noteId = uuidParam(req, 'noteId');
    const query = parseQuery(req, listNoteVersionsQuerySchema);
    res.json(await listNoteVersions(deps.db, getCaller(res), noteId, query));
  });

  // No ETag of our own here: it would look like the note's, but could not be used in If-Match.
  router.get('/:noteId/versions/:version', auth, membership, async (req, res) => {
    const noteId = uuidParam(req, 'noteId');
    res.json(await getNoteVersion(deps.db, getCaller(res), noteId, versionParam(req)));
  });

  router.post('/:noteId/versions/:version/restore', auth, membership, async (req, res) => {
    const noteId = uuidParam(req, 'noteId');
    // Passed on unchecked, as for edits.
    const ifMatch = req.get('If-Match');
    sendNote(
      res,
      await restoreNoteVersion(deps.db, getCaller(res), noteId, versionParam(req), ifMatch),
    );
  });

  return router;
}
