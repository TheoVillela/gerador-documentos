import type { Context } from 'hono';

/** Token do cabeçalho `Authorization: Bearer <token>`; string vazia se ausente. */
export function bearerToken(c: Context): string {
  const header = c.req.header('authorization') ?? '';
  // O esquema não diferencia maiúsculas (RFC 9110); o token sim.
  const match = /^bearer (\S+)$/i.exec(header);
  return match?.[1] ?? '';
}
