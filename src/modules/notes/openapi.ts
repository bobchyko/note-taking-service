/** OpenAPI descriptions of the notes endpoints. Called from src/openapi-document.ts. */
import {
  API_PREFIX,
  bearerSecurity,
  jsonRequest,
  jsonResponse,
  problemResponses,
  type RegisterPaths,
} from '../../http/openapi.js';
import { idParamSchema, versionParamSchema } from '../../http/schemas.js';
import { z } from '../../http/zod.js';
import {
  createNoteSchema,
  listNotesQuerySchema,
  listNoteVersionsQuerySchema,
  noteListSchema,
  noteSchema,
  noteVersionListSchema,
  noteVersionSchema,
  updateNoteSchema,
} from './schemas.js';

const COLLECTION_PATH = `${API_PREFIX}/teams/{teamId}/notes`;
const NOTE_PATH = `${COLLECTION_PATH}/{noteId}`;
const VERSIONS_PATH = `${NOTE_PATH}/versions`;

const teamParams = z.object({ teamId: idParamSchema });
const noteParams = teamParams.extend({ noteId: idParamSchema });
const versionParams = noteParams.extend({ version: versionParamSchema });

/** Response header sent with every single note. */
const etagHeader = {
  ETag: {
    description: 'The version of the note in quotes. Send it as If-Match to edit the note.',
    schema: { type: 'string' as const, example: '"1"' },
  },
};

/** Registers the notes paths. */
export const registerNotesPaths: RegisterPaths = (registry) => {
  const common = { tags: ['Notes'], security: bearerSecurity };

  registry.registerPath({
    ...common,
    method: 'post',
    path: COLLECTION_PATH,
    summary: 'Create a note',
    description: 'Any member can create notes. A note is private unless `visibility` is `team`.',
    request: { params: teamParams, body: jsonRequest(createNoteSchema) },
    responses: {
      201: {
        ...jsonResponse('The new note', noteSchema),
        headers: {
          ...etagHeader,
          Location: { description: 'Path of the new note', schema: { type: 'string' } },
        },
      },
      ...problemResponses(400, 401, 404, 413),
    },
  });

  registry.registerPath({
    ...common,
    method: 'get',
    path: COLLECTION_PATH,
    summary: 'List and search notes',
    description:
      'Returns your own notes and those shared with the team, newest first. Private notes of ' +
      'other members never appear, not even for admins.',
    request: { params: teamParams, query: listNotesQuerySchema },
    responses: {
      200: jsonResponse('One page of notes', noteListSchema),
      ...problemResponses(400, 401, 404),
    },
  });

  registry.registerPath({
    ...common,
    method: 'get',
    path: NOTE_PATH,
    summary: 'Get a note',
    request: { params: noteParams },
    responses: {
      200: { ...jsonResponse('The note', noteSchema), headers: etagHeader },
      // Express answers this by itself when the request's If-None-Match equals our ETag.
      304: { description: 'Unchanged since the version in If-None-Match' },
      ...problemResponses(400, 401, 404),
    },
  });

  registry.registerPath({
    ...common,
    method: 'patch',
    path: NOTE_PATH,
    summary: 'Edit, share or un-share a note',
    description:
      'The author can edit the note and change its visibility. Team admins can edit the title ' +
      'and body of notes shared with the team. Send the ETag of the version you read in ' +
      '`If-Match`; if somebody changed the note since, the edit is rejected with 412.',
    request: {
      params: noteParams,
      headers: z.object({
        'If-Match': z.string().openapi({ example: '"1"', description: 'ETag of the note' }),
      }),
      body: jsonRequest(updateNoteSchema),
    },
    responses: {
      200: { ...jsonResponse('The updated note', noteSchema), headers: etagHeader },
      ...problemResponses(400, 401, 403, 404, 412, 413, 428),
    },
  });

  registry.registerPath({
    ...common,
    method: 'delete',
    path: NOTE_PATH,
    summary: 'Delete a note',
    description:
      'Permanently deletes the note and all its versions. Allowed for its author, and for team admins if it is shared.',
    request: { params: noteParams },
    responses: { 204: { description: 'Deleted' }, ...problemResponses(400, 401, 403, 404) },
  });

  registry.registerPath({
    ...common,
    method: 'get',
    path: VERSIONS_PATH,
    summary: "List a note's versions",
    description:
      'Newest first, without the text. The author sees every version. Everyone else, admins ' +
      'included, sees only versions from times when the note was shared with the team, and only ' +
      'while it is shared now. Hidden versions are left out without saying so.',
    request: { params: noteParams, query: listNoteVersionsQuerySchema },
    responses: {
      200: jsonResponse('One page of versions', noteVersionListSchema),
      ...problemResponses(400, 401, 404),
    },
  });

  registry.registerPath({
    ...common,
    method: 'get',
    path: `${VERSIONS_PATH}/{version}`,
    summary: 'Get one version of a note',
    description: 'Returns 404 for a version you may not see, as for one that does not exist.',
    request: { params: versionParams },
    responses: {
      200: jsonResponse('The version, with its text', noteVersionSchema),
      ...problemResponses(400, 401, 404),
    },
  });

  registry.registerPath({
    ...common,
    method: 'post',
    path: `${VERSIONS_PATH}/{version}/restore`,
    summary: 'Restore an earlier version',
    description:
      'Gives the note the title and body of an earlier version. This adds a new version, so ' +
      'nothing is lost and a restore can be undone. Who can see the note does not change. ' +
      'Allowed for the author, and for team admins if the note is shared and they can see that ' +
      'version. **Careful, authors:** restoring a version from when the note was private, while ' +
      'the note is shared, publishes that text to the team. Send the ETag of the note, not of ' +
      'the old version, in `If-Match`.',
    request: {
      params: versionParams,
      headers: z.object({
        'If-Match': z
          .string()
          .openapi({ example: '"2"', description: "ETag of the note's current version" }),
      }),
    },
    responses: {
      200: { ...jsonResponse('The note after the restore', noteSchema), headers: etagHeader },
      ...problemResponses(400, 401, 403, 404, 412, 428),
    },
  });
};
