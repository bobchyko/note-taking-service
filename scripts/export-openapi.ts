/**
 * Writes the OpenAPI document to docs/openapi.json (`npm run openapi:export`), so it can be read
 * without running the service. Run it after changing an endpoint; a test fails if it is stale.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { renderOpenApiJson } from '../src/openapi-document.js';

const docsFolder = new URL('../docs/', import.meta.url);
await mkdir(docsFolder, { recursive: true });
await writeFile(new URL('openapi.json', docsFolder), renderOpenApiJson());
