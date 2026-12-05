/**
 * Webhooks dos gateways. Servidor com servidor: sem Turnstile, sem CORS, sem token.
 *
 * A rota só autentica o aviso (assinatura) e decide se é um tópico que nos interessa; o
 * caso de uso consulta o gateway e confirma. Resposta sempre mínima (`{ ok: true }` ou
 * `{ error }`): o gateway só olha o status HTTP (2xx = entregue; o resto ele reenvia).
 *
 * Nada do corpo, dos cabeçalhos ou da URL vai para o log: só ids nossos, o id da cobrança
 * (depois de autenticado) e códigos.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { WebhookRequest } from '../domain/payments/provider';
import {
  handlePaymentWebhook,
  type HandlePaymentWebhookResult,
} from '../domain/use-cases/handle-payment-webhook';
import type { AppEnv } from './app-env';
import { deliverAndLog, runAfterResponse } from './delivery';
import { sendOrderLinkAndLog } from './order-link-email';
import { rateLimit } from './rate-limit';
import { log } from '../infra/log';

/** Um aviso do Mercado Pago tem poucas centenas de bytes. */
export const MAX_WEBHOOK_BODY_BYTES = 16 * 1024;

/**
 * Tópicos aceitos. CONFERIR NO SANDBOX o nome exato que a Orders API manda (`order` ou
 * `orders`) e onde (corpo `type`/`topic` e/ou query `type`/`topic`); manter só o certo.
 */
const ORDER_TOPICS = new Set(['order', 'orders']);

/** Tópico só vai para o log se tiver cara de nome de tópico; senão vira `invalid`. */
const LOGGABLE_TOPIC = /^[a-z_.]{1,32}$/;

type Outcome = HandlePaymentWebhookResult['outcome'];

/**
 * 503 = "tente de novo depois" (o gateway reenvia); 200 = recebido, mesmo quando não
 * liberamos nada (repetir não mudaria a resposta da API, só geraria ruído).
 */
const RETRY_OUTCOMES: ReadonlySet<Outcome> = new Set([
  'payment_not_found',
  'orphan_paid',
  'provider_unavailable',
  'unknown_payment',
]);

export const webhooksRoutes = new Hono<AppEnv>();

webhooksRoutes.post(
  '/pix',
  rateLimit('webhook_ip'),
  bodyLimit({
    maxSize: MAX_WEBHOOK_BODY_BYTES,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  }),
  async (c) => {
    const { deps } = c.var;
    const request: WebhookRequest = {
      url: c.req.url,
      headers: lowercaseHeaders(c.req.raw.headers),
      rawBody: await c.req.text(),
    };

    const verified = await deps.paymentProvider.verifyWebhook(request);
    if (!verified.ok) {
      // Só o motivo, nada da requisição: pode ser lixo de qualquer um na internet.
      // `secret_missing` é erro de deploy e aparece aqui também.
      log.warn({ event: 'webhook.invalid_signature', error: verified.reason });
      return c.json({ error: 'invalid_signature' }, 401);
    }
    const { providerRef } = verified;

    const topic = classifyTopic(request);
    if (topic !== 'order') {
      // warn, não info: se o tópico real da Orders API não for o que esperamos, todo
      // pagamento cairia aqui sem confirmar. O alerta aparece no primeiro aviso.
      log.warn({ event: 'webhook.unknown_topic', provider_ref: providerRef, topic });
      return c.json({ ok: true });
    }

    const result = await handlePaymentWebhook(providerRef, deps);
    logOutcome(result, providerRef);
    if (result.outcome === 'confirmed') {
      // E-mail e PDF depois da resposta: nenhum dos dois muda o status HTTP do webhook (ver
      // order-link-email.ts e delivery.ts). O e-mail vem PRIMEIRO: custa quase nada de CPU e
      // o link já funciona sem o PDF (o /pedido mostra "Preparando" e o download gera se
      // faltar). Se a geração do PDF estourar a CPU e matar a invocação, o e-mail já saiu.
      const { orderId } = result;
      await runAfterResponse(
        c,
        (async () => {
          await sendOrderLinkAndLog(orderId, deps);
          await deliverAndLog(orderId, deps);
        })(),
      );
    }
    return RETRY_OUTCOMES.has(result.outcome)
      ? c.json({ error: result.outcome }, 503)
      : c.json({ ok: true });
  },
);

/** `Headers` já guarda os nomes em minúsculas; a cópia vira um objeto simples. */
function lowercaseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    out[name.toLowerCase()] = value;
  });
  return out;
}

/**
 * Notificação de order? Lê `type`/`topic` da query e do corpo JSON (o corpo NÃO é assinado:
 * serve só para filtrar, nunca para escolher qual cobrança processar). Precisa de pelo menos
 * um valor e de todos os presentes serem de order; ausente ou divergente → ignora.
 * Devolve `'order'` ou o tópico para o log: o primeiro valor que não é de order (se tiver
 * formato de tópico; senão `invalid`), ou `none` se não veio nenhum.
 */
function classifyTopic(request: WebhookRequest): string {
  const values: unknown[] = [];
  const query = new URL(request.url).searchParams;
  for (const key of ['type', 'topic']) {
    const value = query.get(key);
    if (value !== null) values.push(value);
  }
  const body = parseJsonObject(request.rawBody);
  if (body) {
    for (const key of ['type', 'topic']) {
      if (key in body) values.push(body[key]);
    }
  }
  if (values.length === 0) return 'none';
  const other = values.find((v) => typeof v !== 'string' || !ORDER_TOPICS.has(v));
  if (other === undefined) return 'order';
  return typeof other === 'string' && LOGGABLE_TOPIC.test(other) ? other : 'invalid';
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}

function logOutcome(result: HandlePaymentWebhookResult, providerRef: string): void {
  if (result.outcome === 'payment_not_found') {
    // Comum quando o aviso chega antes de o checkout gravar: o gateway reenvia.
    log.warn({ event: 'webhook.payment_not_found', provider_ref: providerRef });
    return;
  }
  if (result.outcome === 'orphan_paid') {
    // Dinheiro entrou numa cobrança que não gravamos: estorno manual (ou o reenvio confirma,
    // se o checkout ainda gravar).
    log.error({ event: 'payment.orphan_paid', provider_ref: providerRef });
    return;
  }
  const ids = { order_id: result.orderId, payment_id: result.paymentId, provider_ref: providerRef };
  switch (result.outcome) {
    case 'provider_unavailable':
      log.error({
        event: 'webhook.provider_failed',
        ...ids,
        error: result.cause.code,
        status: result.cause.httpStatus === null ? undefined : String(result.cause.httpStatus),
      });
      return;
    case 'not_paid':
      log.info({ event: 'webhook.not_paid', ...ids, status: result.chargeStatus });
      return;
    case 'amount_mismatch':
      // Dinheiro entrou com valor diferente do pedido: não libera; estorno manual.
      log.error({ event: 'webhook.amount_mismatch', ...ids });
      return;
    case 'confirmed':
      log.info({ event: 'payment.confirmed', ...ids });
      return;
    case 'already_processed':
      log.info({ event: 'webhook.already_processed', ...ids });
      return;
    case 'order_not_payable':
      // Pedido já pago por outra cobrança ou expirado: o dinheiro entrou sem documento.
      log.error({ event: 'payment.refund_required', ...ids });
      return;
    case 'price_mismatch':
      // Pagamento com valor diferente do preço do pedido (bug ou dado mexido): não libera.
      log.error({ event: 'payment.price_mismatch', ...ids });
      return;
    case 'payment_not_pending':
      // Pagamento `refunded`/`failed` que o gateway diz pago: não libera; revisar à mão.
      log.error({ event: 'webhook.payment_not_pending', ...ids });
      return;
    case 'unknown_payment':
      // O pagamento sumiu entre a leitura e a confirmação (não deveria acontecer).
      log.error({ event: 'webhook.unknown_payment', ...ids });
      return;
  }
}
