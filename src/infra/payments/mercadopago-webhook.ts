/**
 * Assinatura do webhook do Mercado Pago (`x-signature`).
 *
 * A seção de validação da documentação não está legível por inteiro; a referência é o
 * validador do SDK oficial Node (`src/utils/webhook/index.ts`, lido em 04/12/2026):
 * - cabeçalho `x-signature: ts=<segundos>,v1=<hex>`;
 * - manifest `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (par ausente é omitido);
 * - HMAC-SHA256 do manifest com a assinatura secreta da aplicação, em hex.
 *
 * A assinatura cobre só o `data.id` (query string), o `x-request-id` e o `ts`, NÃO o corpo.
 * Por isso quem chama usa como id da cobrança SEMPRE o `data.id` devolvido aqui, nunca um
 * campo do corpo. E o webhook é só um aviso: o pagamento é confirmado consultando a API.
 *
 * Só Web Crypto (`crypto.subtle`): roda igual no workerd e no Node dos testes.
 *
 * CONFERIR NO SANDBOX antes do deploy em produção (checklist em docs/architecture.md §10):
 * - variante única do manifest (`data.id` como vem OU em minúsculas);
 * - `ts` em segundos;
 * - se o REENVIO do gateway traz `ts` e assinatura novos. Se repetir o `ts` original, a janela
 *   de 5 min recusaria os reenvios (alargar `SIGNATURE_TOLERANCE_MS`; o replay é inofensivo:
 *   o webhook só dispara uma consulta à API e o processamento é idempotente).
 */
import type { WebhookRejectReason, WebhookVerification } from '../../domain/payments/provider';

/** Diferença máxima entre o `ts` assinado e o nosso relógio (replay e relógio torto). */
export const SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;

/** Id da order (ex.: `ORD01J...`): só letras, dígitos, `-` e `_`. Vai na URL do `GET`. */
export const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** HMAC-SHA256 em hex minúsculo, como o SDK gera e compara. */
const V1_PATTERN = /^[0-9a-f]{64}$/;
/** Segundos desde 1970: até 12 dígitos (o `Number` é exato muito além disso). */
const TS_PATTERN = /^\d{1,12}$/;
/** Um cabeçalho legítimo tem ~80 caracteres; acima disto nem interpreta. */
const MAX_SIGNATURE_HEADER_LENGTH = 512;
/** O `x-request-id` é um UUID; um valor enorme só serve para gastar CPU no HMAC. */
const MAX_REQUEST_ID_LENGTH = 256;

export interface SignedWebhook {
  url: string;
  /** Nomes em minúsculas. */
  headers: Readonly<Record<string, string>>;
}

/** `ts=...,v1=...` → os dois valores, ou `null` se faltar algum ou o formato for estranho. */
export function parseSignatureHeader(header: string): { ts: string; v1: string } | null {
  if (header.length > MAX_SIGNATURE_HEADER_LENGTH) return null;
  let ts: string | undefined;
  let v1: string | undefined;
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (key === 'ts') ts = value;
    else if (key === 'v1') v1 = value;
  }
  if (ts === undefined || v1 === undefined) return null;
  if (!TS_PATTERN.test(ts) || !V1_PATTERN.test(v1)) return null;
  return { ts, v1 };
}

/** Texto assinado, no formato do SDK: pares `chave:valor;`, o ausente fica de fora. */
export function buildManifest(dataId: string, requestId: string | null, ts: string): string {
  return `id:${dataId};${requestId ? `request-id:${requestId};` : ''}ts:${ts};`;
}

/**
 * Confere a assinatura e devolve o `data.id` (o id da cobrança que o gateway avisa),
 * ou o motivo da recusa. Nunca lança por entrada ruim.
 *
 * - Sem `data.id` na query, sem `ts` ou `v1`, `v1` que não é hex de 64 caracteres →
 *   `bad_format`; `ts` fora de ±5 min → `stale_ts`; ambos sem calcular HMAC.
 * - Comparação em tempo constante: `crypto.subtle.verify('HMAC', ...)` recalcula o HMAC e
 *   compara dentro do runtime (BoringSSL `CRYPTO_memcmp` no workerd, `timingSafeEqual` no
 *   Node). Assim não há `===` sobre a assinatura nem comparação feita à mão, e o mesmo código
 *   roda nos dois (`crypto.subtle.timingSafeEqual` só existe no workerd).
 */
export async function verifyMercadoPagoSignature(
  request: SignedWebhook,
  secret: string,
  now: Date,
): Promise<WebhookVerification> {
  if (!secret) return reject('secret_missing');

  let dataId: string | null;
  try {
    dataId = new URL(request.url).searchParams.get('data.id');
  } catch {
    return reject('bad_format');
  }
  // Só ids no formato de order: o valor vai para o banco e para a URL do `GET` no gateway.
  if (dataId === null || !ORDER_ID_PATTERN.test(dataId)) return reject('bad_format');

  const parsed = parseSignatureHeader(request.headers['x-signature'] ?? '');
  if (!parsed) return reject('bad_format');

  // CONFERIR NO SANDBOX: o `ts` em segundos (como no exemplo do SDK). Se vier em
  // milissegundos, todo webhook cai aqui (falha fechada) e o log `webhook.invalid_signature`
  // denuncia.
  const signedAtMs = Number(parsed.ts) * 1000;
  if (Math.abs(now.getTime() - signedAtMs) > SIGNATURE_TOLERANCE_MS) return reject('stale_ts');

  const requestId = request.headers['x-request-id'] ?? null;
  if (requestId !== null && requestId.length > MAX_REQUEST_ID_LENGTH) return reject('bad_format');

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signature = hexToBytes(parsed.v1);

  // CONFERIR NO SANDBOX: a documentação manda usar o `data.id` em minúsculas no manifest
  // quando ele é alfanumérico; o SDK usa como vem. As duas variantes exigem o segredo, então
  // aceitar as duas não enfraquece nada. Depois do teste no sandbox, manter só a certa.
  const candidates = dataId === dataId.toLowerCase() ? [dataId] : [dataId, dataId.toLowerCase()];
  for (const id of candidates) {
    const manifest = encoder.encode(buildManifest(id, requestId, parsed.ts));
    if (await crypto.subtle.verify('HMAC', key, signature, manifest)) {
      return { ok: true, providerRef: dataId };
    }
  }
  return reject('bad_hmac');
}

function reject(reason: WebhookRejectReason): WebhookVerification {
  return { ok: false, reason };
}

/** 64 caracteres hex (já validados) → 32 bytes. */
function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}
