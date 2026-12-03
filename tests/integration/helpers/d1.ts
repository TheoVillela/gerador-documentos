import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';

const MIGRATIONS_DIR = join(import.meta.dirname, '../../../src/db/migrations');

/**
 * Sobe os bindings de verdade no workerd local (o mesmo runtime da Cloudflare), a partir
 * do wrangler.jsonc: D1 (SQLite) com todas as migrations aplicadas e R2 (bucket FILES).
 * Tudo em memória: cada chamada cria um ambiente novo e isolado, descartado no dispose().
 */
export async function createTestPlatform() {
  const proxy = await getPlatformProxy<Env>({
    persist: false, // banco e bucket em memória
    remoteBindings: false, // nunca toca a conta da Cloudflare
    envFiles: [], // não lê .dev.vars nem .env
  });
  const db = proxy.env.DB;
  await applyMigrations(db);
  return { db, files: proxy.env.FILES, env: proxy.env, dispose: () => proxy.dispose() };
}

/** Só o D1 (mantido para os testes que não precisam do R2). */
export async function createTestD1() {
  const { db, dispose } = await createTestPlatform();
  return { db, dispose };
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
