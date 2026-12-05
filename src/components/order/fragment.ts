/**
 * Partes puras da página /pedido (testáveis sem DOM).
 *
 * O token chega no fragmento (`/pedido/#<token>`): o navegador não manda o `#...` ao
 * servidor nem no `Referer`. A página lê, guarda em memória e tira da barra.
 */
import { isValidTokenFormat } from '../../domain/token';

/** `"#<token>"` → token, ou `null` se ausente ou fora do formato (43 caracteres base64url). */
export function readTokenFromHash(hash: string): string | null {
  const candidate = hash.startsWith('#') ? hash.slice(1) : hash;
  return isValidTokenFormat(candidate) ? candidate : null;
}

export interface OrderView {
  status: string;
  templateId: string;
  priceCents: number;
  /** Até quando o pedido (e o download) fica disponível; `null` se ausente ou inválido. */
  expiresAt: Date | null;
}

/** Corpo do `GET /api/orders/current` → só o que a tela usa; `null` se vier fora do formato. */
export function parseOrderSummary(body: unknown): OrderView | null {
  if (!isRecord(body)) return null;
  const { status, templateId, priceCents, expiresAt } = body;
  if (typeof status !== 'string' || typeof templateId !== 'string') return null;
  if (typeof priceCents !== 'number' || !Number.isSafeInteger(priceCents) || priceCents < 0) {
    return null;
  }
  // Prazo é informativo (texto da tela): ausente ou inválido não derruba o resumo.
  const expires = typeof expiresAt === 'string' ? new Date(expiresAt) : null;
  return {
    status,
    templateId,
    priceCents,
    expiresAt: expires && !Number.isNaN(expires.getTime()) ? expires : null,
  };
}

// "/recibo/" (como as páginas são servidas) ou "/recibo"; nada além de um segmento simples.
const LOCAL_PATH = /^\/(?:[a-z0-9-]+\/?)?$/;

/** Nome e página de cada documento, embutidos no HTML no build. */
export type TemplateDirectory = Readonly<Record<string, { name: string; path: string }>>;

/** Lê o diretório embutido; entrada malformada vira diretório vazio (a tela usa um nome genérico). */
export function parseTemplateDirectory(json: string | undefined): TemplateDirectory {
  try {
    const value: unknown = JSON.parse(json ?? '{}');
    if (!isRecord(value)) return {};
    const out: Record<string, { name: string; path: string }> = {};
    for (const [id, entry] of Object.entries(value)) {
      if (!isRecord(entry)) continue;
      const { name, path } = entry;
      // Só caminho local simples ("/recibo/"): nada de "//outro-site" nem "javascript:".
      if (typeof name === 'string' && typeof path === 'string' && LOCAL_PATH.test(path)) {
        out[id] = { name, path };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
