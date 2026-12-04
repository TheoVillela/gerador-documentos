/**
 * Porta do gateway de pagamento. A implementação (Mercado Pago, em
 * src/infra/payments/mercadopago.ts) fica em src/infra; o domínio só conhece este contrato.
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
  /** E-mail de quem paga (o Mercado Pago exige). Nunca vai para log. */
  payerEmail: string;
  /** Validade do Pix pedida ao gateway (ver `PIX_EXPIRATION_MINUTES`). */
  expiresInMinutes: number;
}

/** Por que o gateway falhou. Só o código e o status HTTP vão para o log, nunca o corpo. */
export type PaymentProviderErrorCode =
  /** O gateway respondeu fora de 2xx. */
  | 'http_error'
  /** Não respondeu a tempo. */
  | 'timeout'
  /** Rede (DNS, conexão recusada...). */
  | 'network'
  /** Respondeu 2xx com um corpo que não entendemos (campo faltando, tipo errado). */
  | 'invalid_response'
  /** Devolveu (pela chave de idempotência) uma cobrança cujo Pix já venceu. */
  | 'expired_charge';

/**
 * Falha do gateway que a rota traduz em 502. Falta de configuração (segredo ausente)
 * NÃO é este erro: é bug de deploy e vira 500.
 */
export class PaymentProviderError extends Error {
  override name = 'PaymentProviderError';
  constructor(
    readonly code: PaymentProviderErrorCode,
    /** Status HTTP da resposta do gateway, quando houve resposta. */
    readonly httpStatus: number | null = null,
  ) {
    super(`payment provider error: ${code}${httpStatus === null ? '' : ` (${httpStatus})`}`);
  }
}

export interface PixCharge {
  /** Id da cobrança no gateway (base da idempotência do webhook). */
  providerRef: string;
  /** Código "copia e cola". */
  pixCopyPaste: string;
  /** QR Code em PNG, base64, quando o gateway devolve. */
  qrCodePngBase64: string | null;
  /** Bem menor que a retenção do pedido não pago (48 h): minutos, não horas. */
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

/**
 * Por que um webhook foi recusado (vai para o log; nunca os valores recebidos).
 * - `bad_format`: falta `data.id`, `ts` ou `v1`, ou algum está fora do formato;
 * - `stale_ts`: `ts` fora da janela de tolerância do relógio;
 * - `bad_hmac`: a assinatura não confere;
 * - `secret_missing`: o segredo não está configurado (erro de deploy; recusa tudo).
 */
export type WebhookRejectReason = 'bad_format' | 'stale_ts' | 'bad_hmac' | 'secret_missing';

export type WebhookVerification =
  { ok: true; providerRef: string } | { ok: false; reason: WebhookRejectReason };

export interface PaymentProvider {
  readonly name: PaymentProviderName;
  createPixCharge(input: CreatePixChargeInput): Promise<PixCharge>;
  /** Consulta direta à API do gateway: a fonte da verdade do pagamento. */
  getCharge(providerRef: string): Promise<ChargeStatus>;
  /**
   * Confere a autenticidade do webhook (assinatura HMAC ou token do gateway).
   * - Toda comparação de segredo/assinatura é em tempo constante (`crypto.subtle.verify`
   *   do HMAC ou `crypto.subtle.timingSafeEqual`), nunca `===`.
   * - Devolve o `providerRef` citado, ou o motivo da recusa se não for autêntico.
   * - Não confirma pagamento: o caso de uso busca o pagamento pelo `providerRef`
   *   que NÓS gravamos, chama `getCharge` e aplica `chargeConfirmsPayment`.
   *   Nunca use ids de pedido vindos do corpo do webhook.
   */
  verifyWebhook(request: WebhookRequest): Promise<WebhookVerification>;
}
