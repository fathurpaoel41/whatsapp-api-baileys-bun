import { defineConfig } from 'drizzle-kit';
import { buildDatabaseUrl } from './src/config/env.ts';

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: buildDatabaseUrl(),
  },
});
