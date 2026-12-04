/**
 * Caso de uso: aviso de pagamento do gateway (webhook), já autenticado pela rota.
 *
 * O webhook é só um aviso. Quem confirma é a API do gateway (`getCharge`), e só se a
 * cobrança for a que NÓS gravamos, estiver paga e no valor do pedido. O único caminho
 * para `paid` é `PaymentRepository.confirmPayment`, atômico e idempotente por `providerRef`.
 *
 * Nunca grava `failed`: um Pix vencido continua `pending` (o checkout cria outro). Nada do
 * pagador que o gateway devolve (nome, CPF) é lido nem guardado: `ChargeStatus` não tem
 * esses campos.
 */
import { chargeConfirmsPayment, type ChargeStatus, type PaymentStatus } from '../payments/payment';
import { PaymentProviderError, type PaymentProvider } from '../payments/provider';
import type { Clock, ConfirmPaymentResult, PaymentRepository } from '../ports';

export interface HandlePaymentWebhookDeps {
  payments: PaymentRepository;
  paymentProvider: PaymentProvider;
  clock: Clock;
}

interface PaymentIds {
  orderId: string;
  paymentId: string;
}

export type HandlePaymentWebhookResult =
  /**
   * Não temos pagamento com este `providerRef`. Pode ser o aviso chegando antes de o checkout
   * gravar a cobrança: quem chama responde 503 e o gateway reenvia depois.
   */
  | { outcome: 'payment_not_found' }
  /**
   * Não temos o pagamento, mas a API diz que a cobrança está PAGA: dinheiro entrou numa
   * cobrança que não gravamos (bug, ou checkout que caiu entre o gateway e o banco). Quem
   * chama loga `error` (estorno manual) e responde 503 (se o checkout ainda gravar, o
   * reenvio confirma).
   */
  | { outcome: 'orphan_paid' }
  /** A consulta ao gateway falhou: 503 para reenvio. */
  | ({ outcome: 'provider_unavailable'; cause: PaymentProviderError } & PaymentIds)
  /** A API diz que ainda não está pago (ou falhou, venceu, foi estornado): nada a fazer. */
  | ({ outcome: 'not_paid'; chargeStatus: PaymentStatus } & PaymentIds)
  /** Paga, mas não confere com o que gravamos (valor diferente): estorno manual. */
  | ({ outcome: 'amount_mismatch' } & PaymentIds)
  /** Resultado do `confirmPayment` (ou `already_processed` sem chamar o gateway). */
  | ({ outcome: ConfirmPaymentResult } & PaymentIds);

/**
 * 1. pagamento pelo `providerRef` (o `data.id` assinado, nunca um id do corpo); se não
 *    existe, consulta o gateway só para alertar cobrança paga que não gravamos;
 * 2. já `paid`? webhook repetido: `already_processed` sem consultar o gateway de novo;
 * 3. `getCharge` na API (fonte da verdade);
 * 4. não paga → `not_paid`; paga mas divergente → `amount_mismatch`;
 * 5. `confirmPayment` atômico. Dois avisos simultâneos chegam os dois aqui; o banco deixa
 *    só um confirmar (o outro recebe `already_processed`).
 */
export async function handlePaymentWebhook(
  providerRef: string,
  deps: HandlePaymentWebhookDeps,
): Promise<HandlePaymentWebhookResult> {
  const payment = await deps.payments.findByProviderRef(providerRef);
  if (!payment) return findOrphanPaid(providerRef, deps);
  const ids: PaymentIds = { orderId: payment.orderId, paymentId: payment.id };

  // O gateway reenvia o mesmo aviso várias vezes; uma vez pago, nada muda.
  if (payment.status === 'paid') return { outcome: 'already_processed', ...ids };

  let charge: ChargeStatus;
  try {
    charge = await deps.paymentProvider.getCharge(providerRef);
  } catch (cause) {
    if (cause instanceof PaymentProviderError) {
      return { outcome: 'provider_unavailable', cause, ...ids };
    }
    // Falta de configuração (Access Token ausente) e bugs: 500 pelo onError, e o gateway reenvia.
    throw cause;
  }

  if (charge.status !== 'paid') return { outcome: 'not_paid', chargeStatus: charge.status, ...ids };
  // Também recusa `providerRef` diferente (o adaptador já confere, mas a regra é do domínio).
  if (!chargeConfirmsPayment(charge, payment)) return { outcome: 'amount_mismatch', ...ids };

  const paidAt = charge.paidAt ?? deps.clock.now();
  const outcome = await deps.payments.confirmPayment(providerRef, paidAt);
  return { outcome, ...ids };
}

/**
 * Sem pagamento gravado: pergunta ao gateway (o id é o assinado) se a cobrança está paga,
 * só para alertar. Nada é gravado. Falha do gateway aqui não muda a resposta (503 de
 * qualquer jeito): fica o `payment_not_found` de sempre.
 */
async function findOrphanPaid(
  providerRef: string,
  deps: HandlePaymentWebhookDeps,
): Promise<HandlePaymentWebhookResult> {
  let charge: ChargeStatus;
  try {
    charge = await deps.paymentProvider.getCharge(providerRef);
  } catch (cause) {
    if (cause instanceof PaymentProviderError) return { outcome: 'payment_not_found' };
    throw cause;
  }
  return charge.status === 'paid' ? { outcome: 'orphan_paid' } : { outcome: 'payment_not_found' };
}
