import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../../src/db/migrations');

/**
 * Sobe um D1 de verdade (SQLite rodando no workerd local, o mesmo runtime da Cloudflare),
 * em memória, e aplica todas as migrations de src/db/migrations.
 * Cada chamada cria um banco novo e isolado.
 */
export async function createTestD1() {
  const proxy = await getPlatformProxy<Env>({
    persist: false, // banco em memória, descartado no dispose()
    remoteBindings: false, // nunca toca a conta da Cloudflare
    envFiles: [], // não lê .dev.vars nem .env
  });
  const db = proxy.env.DB;
  await applyMigrations(db);
  return { db, dispose: () => proxy.dispose() };
}

/** Aplica as migrations em ordem, como o `wrangler d1 migrations apply` faz. */
async function applyMigrations(db: D1Database) {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(statements.map((s) => db.prepare(s)));
  }
}
