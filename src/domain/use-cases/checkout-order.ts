/**
 * Caso de uso: checkout do pedido (cobrança Pix).
 *
 * Cria (ou reaproveita) a cobrança Pix no gateway e grava o pagamento `pending`.
 * NUNCA marca o pedido como pago: `paid` só vem do webhook, depois de consultar o gateway.
 */
import { CAPTCHA_ACTIONS } from '../captcha-actions';
import { isExpired, type OrderStatus } from '../orders';
import { PIX_EXPIRATION_MINUTES, type Payment } from '../payments/payment';
import { PaymentProviderError, type PaymentProvider, type PixCharge } from '../payments/provider';
import type { CaptchaVerifier, Clock, OrderRepository, PaymentRepository } from '../ports';
import type { TemplateCatalog } from '../templates';
import { parseEmail } from '../validation/email';
import { findOrderByToken } from './get-order';

const MINUTE_MS = 60 * 1000;

/**
 * Um Pix pendente só é reaproveitado se ainda vale por mais que isto: a pessoa
 * precisa de tempo para abrir o app do banco e pagar.
 */
export const PIX_REUSE_MIN_REMAINING_MS = 2 * MINUTE_MS;

/**
 * Pix novo só se o pedido ainda vive (não foi apagado pela limpeza de 48 h) por toda a
 * validade do Pix e mais esta folga. Senão alguém pagaria um Pix de um pedido cujos
 * dados a limpeza apaga no meio do caminho (pagamento sem documento, estorno manual).
 */
export const PIX_RETENTION_MARGIN_MS = 5 * MINUTE_MS;

export interface CheckoutOrderInput {
  token: string;
  /** Como chegou (ainda não confiável). */
  email: unknown;
  captchaToken: string;
  remoteIp: string | null;
}

export interface CheckoutOrderDeps {
  orders: OrderRepository;
  payments: PaymentRepository;
  paymentProvider: PaymentProvider;
  captcha: CaptchaVerifier;
  templates: TemplateCatalog;
  clock: Clock;
}

export interface PixView {
  copyPaste: string;
  qrPngBase64: string | null;
  expiresAt: Date;
}

export type CheckoutOrderResult =
  | {
      ok: true;
      orderId: string;
      status: OrderStatus;
      priceCents: number;
      pix: PixView;
      /** `true` = devolveu a cobrança pendente que já existia (sem chamar o gateway). */
      reused: boolean;
    }
  | { ok: false; error: 'invalid_email' | 'not_found' }
  | {
      ok: false;
      error: 'already_paid' | 'captcha_failed' | 'captcha_unavailable';
      /** O pedido existe: o id vai para o log (nunca para a resposta). */
      orderId: string;
    }
  | {
      ok: false;
      error: 'payment_provider_unavailable';
      orderId: string;
      cause: PaymentProviderError;
    };

/**
 * Ordem:
 * 1. e-mail válido (antes do captcha: o token do Turnstile é de uso único, e um erro de
 *    digitação não pode gastá-lo);
 * 2. pedido existe, não venceu, ainda tem dados (senão `not_found`, o mesmo 404 de sempre)
 *    e não está pago (`already_paid`);
 * 3. captcha (antes de qualquer chamada ao gateway: robô não gera cobrança);
 * 4. cobrança pendente com Pix ainda válido? Devolve a mesma, sem chamar o gateway;
 * 5. senão: `draft → awaiting_payment` (compare-and-set) ANTES de criar a cobrança, para
 *    que um Pix que exista sempre encontre o pedido pronto para ser confirmado pelo webhook;
 *    cria a cobrança com chave de idempotência `<orderId>:<n>` (n = cobranças já gravadas)
 *    e grava o pagamento `pending`. Se o gateway devolver (pela chave) uma cobrança já
 *    morta, ela fica gravada e há UMA nova tentativa com n + 1; morta de novo → 502;
 * 6. grava o e-mail no pedido (só depois do sucesso: checkout que falhou não guarda e-mail).
 *
 * Corrida (duas requisições ao mesmo tempo, ex.: clique duplo): as duas leem n igual e
 * mandam a MESMA chave de idempotência; o gateway devolve a mesma cobrança às duas. A
 * primeira grava; a segunda esbarra no UNIQUE de `provider_ref` (`createIfNew` → `false`)
 * e relê o pagamento gravado. Resultado: uma cobrança só.
 */
export async function checkoutOrder(
  input: CheckoutOrderInput,
  deps: CheckoutOrderDeps,
): Promise<CheckoutOrderResult> {
  const email = parseEmail(input.email);
  if (email === null) return { ok: false, error: 'invalid_email' };

  const order = await findOrderByToken(input.token, deps.orders);
  if (!order) return { ok: false, error: 'not_found' };
  const now = deps.clock.now();
  if (isExpired(order, now) || order.formData === null) return { ok: false, error: 'not_found' };
  if (order.status !== 'draft' && order.status !== 'awaiting_payment') {
    return { ok: false, error: 'already_paid', orderId: order.id };
  }

  const captcha = await deps.captcha.verify(
    input.captchaToken,
    input.remoteIp,
    CAPTCHA_ACTIONS.checkout,
  );
  if (captcha === 'unavailable') {
    return { ok: false, error: 'captcha_unavailable', orderId: order.id };
  }
  if (captcha !== 'ok') return { ok: false, error: 'captcha_failed', orderId: order.id };

  const existing = await deps.payments.listByOrderId(order.id);
  const reusable = findReusable(existing, now);
  if (reusable) {
    if (order.status === 'draft') await deps.orders.markAwaitingPayment(order.id);
    await deps.orders.saveCheckoutEmail(order.id, email);
    return success(order.id, order.priceCents, reusable, true);
  }

  const pixWindowEnd = new Date(
    now.getTime() + PIX_EXPIRATION_MINUTES * MINUTE_MS + PIX_RETENTION_MARGIN_MS,
  );
  if (isExpired(order, pixWindowEnd)) return { ok: false, error: 'not_found' };

  if (order.status === 'draft') await deps.orders.markAwaitingPayment(order.id);

  // Nome do documento (público), nunca dado da pessoa: aparece no app do banco e fica no gateway.
  const templateName =
    deps.templates.get(order.templateId, order.templateVersion)?.meta.name ?? 'Documento';

  // Até 2 tentativas: a chave `<orderId>:<n>` pode devolver uma cobrança antiga que já
  // morreu (ex.: o gateway criou o Pix, a resposta se perdeu num timeout e a pessoa voltou
  // depois de 30 min). Ela é gravada mesmo assim (o n avança) e a 2ª tentativa usa n + 1.
  for (let attempt = 0; attempt < 2; attempt++) {
    let charge: PixCharge;
    try {
      charge = await deps.paymentProvider.createPixCharge({
        orderId: order.id,
        amountCents: order.priceCents,
        description: `DocGen - ${templateName}`,
        idempotencyKey: `${order.id}:${existing.length + attempt}`,
        payerEmail: email,
        expiresInMinutes: PIX_EXPIRATION_MINUTES,
      });
    } catch (cause) {
      if (cause instanceof PaymentProviderError) {
        return { ok: false, error: 'payment_provider_unavailable', orderId: order.id, cause };
      }
      throw cause;
    }

    const payment: Payment = {
      id: crypto.randomUUID(),
      orderId: order.id,
      provider: deps.paymentProvider.name,
      providerRef: charge.providerRef,
      method: 'pix',
      amountCents: order.priceCents,
      status: 'pending',
      createdAt: now,
      paidAt: null,
      pixCopyPaste: charge.pixCopyPaste,
      pixQrPngBase64: charge.qrCodePngBase64,
      pixExpiresAt: charge.expiresAt,
    };
    const stored = (await deps.payments.createIfNew(payment))
      ? payment
      : await deps.payments.findByProviderRef(charge.providerRef);
    // A cobrança devolvida pelo gateway é de outro pedido? Só com bug nosso na chave de
    // idempotência; nunca mostrar o Pix de outra pessoa.
    if (!stored || stored.orderId !== order.id) {
      throw new Error('Stored payment does not belong to this order');
    }
    if (isUsable(stored, now)) {
      await deps.orders.saveCheckoutEmail(order.id, email);
      return success(order.id, order.priceCents, stored, false);
    }
  }
  // Duas cobranças mortas seguidas: algo errado no gateway (ou no relógio). Não mostra
  // um Pix que o banco recusaria.
  return {
    ok: false,
    error: 'payment_provider_unavailable',
    orderId: order.id,
    cause: new PaymentProviderError('expired_charge'),
  };
}

/** O pagamento pendente mais novo cujo Pix ainda vale por mais de `PIX_REUSE_MIN_REMAINING_MS`. */
function findReusable(payments: readonly Payment[], now: Date): Payment | null {
  for (let i = payments.length - 1; i >= 0; i--) {
    if (isUsable(payments[i], now)) return payments[i];
  }
  return null;
}

/** Pendente, com o código Pix gravado e valendo por mais de `PIX_REUSE_MIN_REMAINING_MS`. */
function isUsable(p: Payment, now: Date): boolean {
  return (
    p.status === 'pending' &&
    p.pixCopyPaste !== null &&
    p.pixExpiresAt !== null &&
    p.pixExpiresAt.getTime() - now.getTime() > PIX_REUSE_MIN_REMAINING_MS
  );
}

function success(
  orderId: string,
  priceCents: number,
  payment: Payment,
  reused: boolean,
): CheckoutOrderResult {
  if (payment.pixCopyPaste === null || payment.pixExpiresAt === null) {
    throw new Error('Pix payment without copy-paste code or expiration');
  }
  return {
    ok: true,
    orderId,
    // Checkout nunca leva a `paid`: depois dele o pedido está aguardando o webhook.
    status: 'awaiting_payment',
    priceCents,
    pix: {
      copyPaste: payment.pixCopyPaste,
      qrPngBase64: payment.pixQrPngBase64,
      expiresAt: payment.pixExpiresAt,
    },
    reused,
  };
}
