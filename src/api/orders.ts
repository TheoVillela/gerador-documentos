/**
 * Rotas de pedido.
 *
 * O token do pedido NUNCA vai na URL: o link da tela leva o token no fragmento
 * (`/pedido/#<token>`, que o navegador não envia ao servidor nem no Referer) e a
 * API recebe no cabeçalho `Authorization: Bearer <token>` (que não entra nos logs
 * de requisição do Workers).
 *
 * Tudo que sai daqui é ligado a um pedido, inclusive o PDF da prévia: `no-store` em
 * todas as respostas, para nenhum navegador ou proxy guardar uma cópia.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { checkoutOrder } from '../domain/use-cases/checkout-order';
import { createOrder } from '../domain/use-cases/create-order';
import { downloadOrder } from '../domain/use-cases/download-order';
import { getOrderSummary } from '../domain/use-cases/get-order';
import { getOrderPreview } from '../domain/use-cases/get-order-preview';
import { getOrderReview } from '../domain/use-cases/get-order-review';
import type { AppEnv } from './app-env';
import { bearerToken } from './bearer';
import { logDelivered, logDeliveryFailure, logOrphan } from './delivery';
import { errorName, log } from '../infra/log';
import { PDF_CSP } from '../security-headers';
import { rateLimit } from './rate-limit';

/** Bem acima do maior formulário válido; o corpo é cortado ANTES de interpretar o JSON. */
export const MAX_BODY_BYTES = 16 * 1024;

/** Envelope da requisição; o `formData` é validado depois, pelo schema do template. */
const createOrderBody = z.strictObject({
  templateId: z.string().max(64),
  formData: z.unknown(),
  captchaToken: z.string().max(2048), // limite do token do Turnstile
});

/** Checkout: só e-mail e token do captcha. Corpo pequeno, cortado antes do JSON. */
export const MAX_CHECKOUT_BODY_BYTES = 4 * 1024;

/**
 * Envelope do checkout. O e-mail é só "texto"; o formato (e os 254 caracteres) quem
 * confere é o caso de uso, que responde 422 `invalid_email` em vez de 400.
 */
const checkoutBody = z.strictObject({
  email: z.string().max(1024),
  captchaToken: z.string().max(2048),
});

const CHECKOUT_STATUS_BY_ERROR = {
  invalid_email: 422,
  not_found: 404,
  already_paid: 409,
  captcha_failed: 403,
  captcha_unavailable: 503,
  payment_provider_unavailable: 502,
} as const;

const STATUS_BY_ERROR = {
  // 422, não 404: a rota existe; o problema é um valor dentro do corpo.
  unknown_template: 422,
  invalid_form: 422,
  captcha_failed: 403,
  captcha_unavailable: 503,
} as const;

/** Conteúdo ligado a um pedido é privado: nem navegador nem proxy guardam. */
function noStore(c: Context) {
  c.header('Cache-Control', 'no-store');
}

/** `application/json`, com ou sem parâmetros (`; charset=utf-8`), sem diferenciar maiúsculas. */
function isJson(contentType: string | undefined): boolean {
  return contentType?.split(';')[0]?.trim().toLowerCase() === 'application/json';
}

export const ordersRoutes = new Hono<AppEnv>();

// Antes de tudo (inclusive do bodyLimit): toda resposta destas rotas, até o 413, sai com no-store.
ordersRoutes.use(async (c, next) => {
  noStore(c);
  await next();
});

// Limite antes do bodyLimit e do JSON: requisição barrada não custa nem a leitura do corpo.
ordersRoutes.post(
  '/',
  rateLimit('create_order_ip'),
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  }),
  async (c) => {
    if (!isJson(c.req.header('content-type'))) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const body = createOrderBody.safeParse(raw);
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);

    const { deps } = c.var;
    const result = await createOrder(
      {
        templateId: body.data.templateId,
        formData: body.data.formData,
        captchaToken: body.data.captchaToken,
        remoteIp: c.req.header('cf-connecting-ip') ?? null,
      },
      deps,
    );

    if (!result.ok) {
      // Só o código: nada do formulário (nem os erros, que podem citar o que foi digitado).
      // captcha_unavailable é problema nosso (operacional): warn. O resto é entrada recusada.
      const level = result.error === 'captcha_unavailable' ? 'warn' : 'info';
      log[level]({ event: 'order.create_rejected', error: result.error });
      const status = STATUS_BY_ERROR[result.error];
      if (result.error === 'captcha_unavailable') c.header('Retry-After', '5');
      return result.error === 'invalid_form'
        ? c.json({ error: result.error, fields: result.fields }, status)
        : c.json({ error: result.error }, status);
    }

    log.info({
      event: 'order.created',
      order_id: result.orderId,
      template_id: result.templateId,
      template_version: result.templateVersion,
    });
    return c.json({ token: result.token }, 201);
  },
);

ordersRoutes.get('/current', rateLimit('order_read_ip', 'order_read_token'), async (c) => {
  const summary = await getOrderSummary(bearerToken(c), c.var.deps);
  // Sem token, token mal formado ou inexistente: a mesma resposta (não revela se existe).
  if (!summary) return c.json({ error: 'not_found' }, 404);
  return c.json({ ...summary, expiresAt: summary.expiresAt.toISOString() });
});

/**
 * "Confira seus dados": os dados do pedido para leitura na tela da prévia, mais os valores
 * gravados (para o "Corrigir dados", só em `draft`). Só antes do pagamento; o resto é o
 * mesmo 404. Entrega tudo o que foi digitado, inclusive o que a prévia bloqueia: ver o
 * topo de `get-order-review.ts` (por que é seguro e quando rever).
 * Mesmo orçamento da consulta de status (`order_read`): é JSON pequeno, sem PDF.
 * Nada do corpo vai para log (são dados pessoais).
 */
ordersRoutes.get('/current/data', rateLimit('order_read_ip', 'order_read_token'), async (c) => {
  const result = await getOrderReview(bearerToken(c), c.var.deps);
  if (!result.ok) {
    if (result.error === 'review_failed') {
      // Só o nome: a mensagem do Zod pode citar o texto digitado.
      log.error({
        event: 'order.review_failed',
        order_id: result.orderId,
        error: errorName(result.cause),
      });
      return c.json({ error: 'review_failed' }, 500);
    }
    return c.json({ error: 'not_found' }, 404);
  }
  // `values` só existe em `draft` (o caso de uso já omite em `awaiting_payment`).
  return c.json({
    templateId: result.templateId,
    sections: result.sections,
    ...(result.values ? { values: result.values } : {}),
  });
});

ordersRoutes.get('/current/preview', rateLimit('order_pdf_ip', 'order_pdf_token'), async (c) => {
  // Falha do banco não é capturada aqui: vai para o onError global, como em `/current`.
  const result = await getOrderPreview(bearerToken(c), c.var.deps);
  if (!result.ok) {
    if (result.error === 'preview_failed') {
      // Só o nome: a mensagem do Zod ou do pdf-lib pode citar o texto digitado.
      log.error({
        event: 'order.preview_failed',
        order_id: result.orderId,
        error: errorName(result.cause),
      });
      return c.json({ error: 'preview_failed' }, 500);
    }
    // Mesmo 404 da consulta: sem token, mal formado, inexistente, expirado ou já apagado.
    return c.json({ error: 'not_found' }, 404);
  }
  // Etapa "viu a prévia" do funil: a prévia não fica gravada no banco (docs/funil.md).
  log.info({ event: 'order.previewed', order_id: result.orderId, template_id: result.templateId });
  // Cópia para um Uint8Array<ArrayBuffer> (o que o Hono aceita) sem `as`; o PDF tem poucos KB.
  return c.body(new Uint8Array(result.pdf), 200, {
    'Content-Type': 'application/pdf',
    // `inline`: abre no visualizador do navegador. Nome fixo, nunca dado da pessoa.
    'Content-Disposition': `inline; filename="${result.filename}"`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': PDF_CSP,
  });
});

/** Quanto a tela espera antes de tentar o download de novo, quando a entrega falhou. */
export const DOWNLOAD_RETRY_AFTER_SECONDS = 10;

/**
 * PDF final. Só pedido pago, dentro do prazo e com dados; o resto é o mesmo 404 (não
 * revela se o pedido existe nem em que status está). `paid` sem PDF: entrega aqui mesmo.
 */
ordersRoutes.get('/current/download', rateLimit('order_pdf_ip', 'order_pdf_token'), async (c) => {
  // Falha do banco não é capturada aqui: vai para o onError global, como nas outras rotas.
  const result = await downloadOrder(bearerToken(c), c.var.deps);
  if (!result.ok) {
    if (result.error === 'not_found') return c.json({ error: 'not_found' }, 404);
    if (result.error === 'file_missing') {
      // `delivered` sem o objeto no storage: não deveria acontecer (bug ou apagado por fora).
      log.error({ event: 'download.file_missing', order_id: result.orderId });
      return c.json({ error: 'internal_error' }, 500);
    }
    if (result.error === 'order_changed') {
      log.warn({ event: 'delivery.skipped', order_id: result.orderId, error: result.error });
      if (result.orphanCleanupFailed) logOrphan(result.orderId);
    } else {
      logDeliveryFailure(result);
      // Geração falhou: o mesmo dado com o mesmo template falha de novo. Não adianta
      // "tente de novo": código próprio, e a tela manda falar com o suporte.
      if (result.stage === 'generate') return c.json({ error: 'delivery_failed' }, 500);
    }
    // Storage, banco ou pedido mudando: passageiro, a próxima tentativa refaz.
    c.header('Retry-After', String(DOWNLOAD_RETRY_AFTER_SECONDS));
    return c.json({ error: 'delivery_pending' }, 503);
  }
  if (result.deliveredNow) {
    logDelivered({
      id: result.orderId,
      templateId: result.templateId,
      templateVersion: result.templateVersion,
    });
  }
  if (result.orphanCleanupFailed) logOrphan(result.orderId);
  log.info({ event: 'order.downloaded', order_id: result.orderId });
  // A cópia é necessária: o Hono só aceita `Uint8Array<ArrayBuffer>` e a porta devolve
  // `Uint8Array<ArrayBufferLike>` (que pode ser SharedArrayBuffer). Estreitar a porta mexeria em
  // todos os fakes de storage; o PDF tem poucos KB.
  return c.body(new Uint8Array(result.pdf), 200, {
    'Content-Type': 'application/pdf',
    // `attachment`: baixa o arquivo. Nome fixo pelo documento, nunca dado da pessoa.
    'Content-Disposition': `attachment; filename="${result.filename}"`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': PDF_CSP,
  });
});

/**
 * Checkout: cria (ou reaproveita) a cobrança Pix do pedido e devolve o QR Code e o
 * copia e cola. Nunca confirma pagamento: o pedido fica `awaiting_payment` até o webhook.
 */
ordersRoutes.post(
  '/current/checkout',
  rateLimit('checkout_ip', 'checkout_token'),
  bodyLimit({
    maxSize: MAX_CHECKOUT_BODY_BYTES,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  }),
  async (c) => {
    if (!isJson(c.req.header('content-type'))) {
      return c.json({ error: 'unsupported_media_type' }, 415);
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'invalid_json' }, 400);
    }
    const body = checkoutBody.safeParse(raw);
    if (!body.success) return c.json({ error: 'invalid_request' }, 400);

    const result = await checkoutOrder(
      {
        token: bearerToken(c),
        email: body.data.email,
        captchaToken: body.data.captchaToken,
        remoteIp: c.req.header('cf-connecting-ip') ?? null,
      },
      c.var.deps,
    );

    if (!result.ok) {
      const status = CHECKOUT_STATUS_BY_ERROR[result.error];
      if (result.error === 'payment_provider_unavailable') {
        // Só id do pedido, código e status HTTP do gateway: nunca corpo, token nem e-mail.
        log.error({
          event: 'checkout.provider_failed',
          order_id: result.orderId,
          error: result.cause.code,
          status: result.cause.httpStatus === null ? undefined : String(result.cause.httpStatus),
        });
      } else {
        // captcha_unavailable é problema nosso (operacional): warn. O resto é entrada recusada.
        const level = result.error === 'captcha_unavailable' ? 'warn' : 'info';
        log[level]({
          event: 'checkout.rejected',
          error: result.error,
          // Com pedido achado (409, captcha), o id ajuda a investigar; nunca o token.
          order_id: 'orderId' in result ? result.orderId : undefined,
        });
      }
      if (result.error === 'captcha_unavailable') c.header('Retry-After', '5');
      return c.json({ error: result.error }, status);
    }

    log.info({
      event: result.reused ? 'checkout.reused' : 'checkout.created',
      order_id: result.orderId,
    });
    return c.json({
      status: result.status,
      priceCents: result.priceCents,
      pix: {
        copyPaste: result.pix.copyPaste,
        qrPngBase64: result.pix.qrPngBase64,
        expiresAt: result.pix.expiresAt.toISOString(),
      },
    });
  },
);
