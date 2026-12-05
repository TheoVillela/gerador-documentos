/**
 * Limite de requisições da API (Workers Rate Limiting, um binding por limitador).
 *
 * É um FREIO DE CUSTO, não controle de acesso: protege D1, R2, CPU do PDF, o Mercado Pago e
 * os logs contra rajadas. Por isso falha ABERTO: se o limitador cair, a requisição passa (com
 * log `error`). Turnstile, assinatura do webhook e token continuam fechados.
 *
 * Os limites da Cloudflare são aproximados e por local da rede (cada data center conta
 * separado); servem contra rajada, não como cota exata.
 * Docs: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
 *
 * Nada de IP nem de token no log: só o nome do limitador.
 */
import type { MiddlewareHandler } from 'hono';
import type { RateLimiter } from '../domain/ports';
import { hashToken, isValidTokenFormat } from '../domain/token';
import { errorName, log } from '../infra/log';
import type { AppEnv } from './app-env';
import { bearerToken } from './bearer';
import { withTimeout } from './timeout';

export type { RateLimiter } from '../domain/ports';

/**
 * Janela de todos os limitadores, em segundos (a Cloudflare só aceita 10 ou 60). Também é o
 * `Retry-After` do 429. O teste `rate-limit-config.test.ts` confere que o wrangler.jsonc usa esta.
 */
export const RATE_LIMIT_PERIOD_SECONDS = 60;

/**
 * Quanto esperar o limitador. A documentação diz que a checagem usa um contador local (rápida);
 * se não responder nisto, é falha: a requisição passa (fail-open) em vez de ficar presa.
 */
export const RATE_LIMITER_TIMEOUT_MS = 1000;

type KeyKind = 'ip' | 'token';

/**
 * Os limitadores e o tipo de chave de cada um. Cada nome vira um binding `RATE_LIMIT_<NOME>`
 * (montado em `deps.ts`). **Os números (limite por minuto) moram só no wrangler.jsonc**, que é
 * quem a Cloudflare lê, e estão documentados na tabela do architecture.md (seção 10).
 *
 * Por que IP e token separados: muita gente divide o mesmo IP (CGNAT de operadora móvel,
 * empresa), então o limite por IP é folgado; o do token (um pedido) é o apertado.
 */
export const RATE_LIMITS = {
  /** POST /api/orders: cada um grava uma linha no D1 (o Turnstile já freia robôs). */
  create_order_ip: 'ip',
  /** GET /api/orders/current: leitura no D1; a tela consulta a cada 5 s esperando o Pix. */
  order_read_token: 'token',
  order_read_ip: 'ip',
  /** Prévia e download: cada chamada pode gerar um PDF (CPU; amplificação). */
  order_pdf_token: 'token',
  order_pdf_ip: 'ip',
  /** Checkout: cria order no Mercado Pago com e-mail de terceiro (antifraude da conta). */
  checkout_token: 'token',
  checkout_ip: 'ip',
  /** Webhook: folgado (o Mercado Pago reenvia o que recebe 429); freia o lixo da internet. */
  webhook_ip: 'ip',
  /** Health: toca D1 e R2; o monitor chama a cada poucos minutos. */
  health_ip: 'ip',
} as const satisfies Record<string, KeyKind>;

export type RateLimitName = keyof typeof RATE_LIMITS;
export type RateLimiters = Readonly<Record<RateLimitName, RateLimiter>>;

/**
 * Hex do SHA-256 do token que vira chave: 128 bits bastam para não colidir, e a chave nunca é
 * o token (nem o hash inteiro que está no banco).
 */
const TOKEN_KEY_HEX_CHARS = 32;

/**
 * Middleware: passa a requisição pelos limitadores dados, em paralelo. Estourou um → 429.
 * Limitador de token sem token válido na requisição é pulado (a rota responde 404 de
 * qualquer jeito, e o de IP continua valendo).
 */
export function rateLimit(...names: RateLimitName[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const keys = await requestKeys(c.req.header('cf-connecting-ip'), bearerToken(c));
    const limiters = c.var.deps.rateLimiters;

    const outcomes = await Promise.all(
      names.map(async (name) => {
        const key = keys[RATE_LIMITS[name]];
        if (key === null) return { name, allowed: true };
        try {
          const allowed = await withTimeout(limiters[name].limit(key), RATE_LIMITER_TIMEOUT_MS);
          return { name, allowed };
        } catch (err) {
          // Fail-open (lançou, rejeitou ou demorou): o limitador é freio de custo; derrubar o
          // checkout por falha dele seria pior. Um log por limitador que falhou.
          log.error({ event: 'rate_limit.limiter_failed', component: name, error: errorName(err) });
          return { name, allowed: true };
        }
      }),
    );

    const hit = outcomes.find((o) => !o.allowed);
    if (hit) {
      log.warn({ event: 'rate_limit.hit', component: hit.name });
      c.header('Cache-Control', 'no-store');
      c.header('Retry-After', String(RATE_LIMIT_PERIOD_SECONDS));
      return c.json({ error: 'rate_limited' }, 429);
    }
    await next();
  };
}

/** Chaves da requisição: IP (ver `ipRateLimitKey`) e prefixo do hash do token. */
async function requestKeys(
  ip: string | undefined,
  token: string,
): Promise<Record<KeyKind, string | null>> {
  return {
    ip: ipRateLimitKey(ip),
    token: isValidTokenFormat(token)
      ? `token:${(await hashToken(token)).slice(0, TOKEN_KEY_HEX_CHARS)}`
      : null,
  };
}

/**
 * Chave de IP. O IP vem só do `cf-connecting-ip`, que a Cloudflare põe (e sobrescreve) na borda;
 * sem ele (só fora da Cloudflare), todos dividem `ip:unknown`.
 * - IPv4: o endereço inteiro.
 * - IPv6: o prefixo /64. Um provedor entrega um /64 inteiro para cada cliente; com a chave no
 *   /128, quem troca o sufixo ganharia um balde novo a cada requisição. Formas equivalentes
 *   (`::` comprimido, zeros à esquerda, maiúsculas) dão a mesma chave.
 * - IPv4 mapeado em IPv6 (`::ffff:a.b.c.d`): tratado como o IPv4.
 * Texto que não é IP válido (não deveria vir da Cloudflare) vira chave como está, em minúsculas.
 */
export function ipRateLimitKey(ip: string | undefined): string {
  const value = (ip ?? '').trim().toLowerCase();
  if (value === '') return 'ip:unknown';
  if (!value.includes(':')) return `ip:${value}`;
  const groups = parseIpv6(value);
  if (!groups) return `ip:${value}`;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [hi, lo] = [groups[6], groups[7]];
    return `ip:${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return `ip:${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}

/** IPv6 em 8 grupos de 16 bits, ou `null` se mal formado. Aceita IPv4 no fim e zona (`%eth0`). */
function parseIpv6(text: string): number[] | null {
  const address = text.split('%', 1)[0];
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const compressed = halves.length === 2;
  const head = parseGroups(halves[0], !compressed);
  const tail = compressed ? parseGroups(halves[1], true) : [];
  if (!head || !tail) return null;
  if (!compressed) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/** `"2001:db8"` → `[0x2001, 0xdb8]`; o último pedaço pode ser IPv4 se `v4AtEnd`. */
function parseGroups(part: string, v4AtEnd: boolean): number[] | null {
  if (part === '') return [];
  const pieces = part.split(':');
  const out: number[] = [];
  for (const [i, piece] of pieces.entries()) {
    if (v4AtEnd && i === pieces.length - 1 && piece.includes('.')) {
      const v4 = parseIpv4(piece);
      if (!v4) return null;
      out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
    } else if (/^[0-9a-f]{1,4}$/.test(piece)) {
      out.push(parseInt(piece, 16));
    } else {
      return null;
    }
  }
  return out;
}

function parseIpv4(text: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}
