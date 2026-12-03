import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../../db/schema';

export function createDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type Db = ReturnType<typeof createDb>;

/**
 * Linhas alteradas por um UPDATE/DELETE. Tipado como `D1Result` de propósito:
 * se uma atualização do Drizzle mudar o formato, o compilador avisa (em vez de
 * todo compare-and-set passar a devolver `false` calado).
 */
export function changesOf(result: D1Result): number {
  return result.meta.changes;
}
