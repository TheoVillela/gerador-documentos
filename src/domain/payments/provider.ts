/**
 * Porta do gateway de pagamento. A implementação (Mercado Pago ou Asaas)
 * fica em src/infra; o domínio só conhece este contrato.
 */
import type { ChargeStatus, PaymentProviderName } from './payment';

export interface CreatePixChargeInput {
  orderId: string;
  amountCents: number;
  /**
   * Aparece no app do banco de quem paga e fica no gateway (terceiro).
   * Nunca coloque nome, CPF nem dados do documento. Ex.: "Recibo - pedido 1a2b3c".
   */
  description: string;
  /**
   * Evita cobrança duplicada se a pessoa clicar duas vezes em "pagar".
   * O adaptador envia como chave de idempotência do gateway (ex.: `X-Idempotency-Key`).
   */
  idempotencyKey: string;
}

export interface PixCharge {
  /** Id da cobrança no gateway (base da idempotência do webhook). */
  providerRef: string;
  /** Código "copia e cola". */
  pixCopyPaste: string;
  /** QR Code em PNG, base64, quando o gateway devolve. */
  qrCodePngBase64: string | null;
  /** Deve ser bem menor que a retenção de 30 dias (horas, não dias). */
  expiresAt: Date;
}

/** Requisição do webhook, sem depender de framework HTTP. */
export interface WebhookRequest {
  /** URL completa: o Mercado Pago assina valores que vêm da query string. */
  url: string;
  /** Nomes dos headers sempre em minúsculas. */
  headers: Readonly<Record<string, string>>;
  rawBody: string;
}

export interface PaymentProvider {
  readonly name: PaymentProviderName;
  createPixCharge(input: CreatePixChargeInput): Promise<PixCharge>;
  /** Consulta direta à API do gateway: a fonte da verdade do pagamento. */
  getCharge(providerRef: string): Promise<ChargeStatus>;
  /**
   * Confere a autenticidade do webhook (assinatura HMAC ou token do gateway).
   * - Toda comparação de segredo/assinatura é em tempo constante
   *   (`crypto.subtle.timingSafeEqual`), nunca `===`.
   * - Devolve o `providerRef` citado, ou `null` se não for autêntico.
   * - Não confirma pagamento: o caso de uso busca o pagamento pelo `providerRef`
   *   que NÓS gravamos, chama `getCharge` e aplica `chargeConfirmsPayment`.
   *   Nunca use ids de pedido vindos do corpo do webhook.
   */
  verifyWebhook(request: WebhookRequest): Promise<{ providerRef: string } | null>;
}
