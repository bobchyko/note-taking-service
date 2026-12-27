// drizzle-kit configuration, used only by `npm run db:generate`. It compares src/db/schema.ts with
// the last snapshot in drizzle/meta and writes a new SQL migration. No database connection needed.
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
