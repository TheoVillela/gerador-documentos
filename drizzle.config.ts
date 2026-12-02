import { defineConfig } from 'drizzle-kit';

// Usado só pelo `npm run db:generate`, que gera migrations SQL a partir do schema.
// As migrations são aplicadas pelo Wrangler (`wrangler d1 migrations apply`).
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
});
