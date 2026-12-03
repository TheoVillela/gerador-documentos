/**
 * Rotas de pedido.
 *
 * O token do pedido NUNCA vai na URL: o link da tela leva o token no fragmento
 * (`/pedido#<token>`, que o navegador não envia ao servidor nem no Referer) e a
 * API recebe no cabeçalho `Authorization: Bearer <token>` (que não entra nos logs
 * de requisição do Workers).
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { createOrder } from '../domain/use-cases/create-order';
import { getOrderSummary } from '../domain/use-cases/get-order';
import type { AppEnv } from './app-env';
import { log } from '../infra/log';

/** Bem acima do maior formulário válido; o corpo é cortado ANTES de interpretar o JSON. */
export const MAX_BODY_BYTES = 16 * 1024;

/** Envelope da requisição; o `formData` é validado depois, pelo schema do template. */
const createOrderBody = z.strictObject({
  templateId: z.string().max(64),
  formData: z.unknown(),
  captchaToken: z.string().max(2048), // limite do token do Turnstile
});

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

/** Token do cabeçalho `Authorization: Bearer <token>`; string vazia se ausente. */
function bearerToken(c: Context): string {
  const header = c.req.header('authorization') ?? '';
  // O esquema não diferencia maiúsculas (RFC 9110); o token sim.
  const match = /^bearer (\S+)$/i.exec(header);
  return match?.[1] ?? '';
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

ordersRoutes.post(
  '/',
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

ordersRoutes.get('/current', async (c) => {
  const summary = await getOrderSummary(bearerToken(c), c.var.deps);
  // Sem token, token mal formado ou inexistente: a mesma resposta (não revela se existe).
  if (!summary) return c.json({ error: 'not_found' }, 404);
  return c.json({ ...summary, expiresAt: summary.expiresAt.toISOString() });
});
