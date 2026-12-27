/**
 * Zod with OpenAPI support. Modules import `z` from here, not from 'zod'.
 *
 * zod-to-openapi adds an `.openapi()` method by patching Zod, and only schemas created after the
 * patch have it. Importing `z` through this file guarantees that order.
 */
import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);

export { z };
