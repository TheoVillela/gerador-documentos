/**
 * Pagamento: status, tipo e a regra que diz quando uma cobrança confirma o pagamento.
 * Fonte da verdade dos status (o schema do banco importa daqui).
 */

export const PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_PROVIDERS = ['mercadopago', 'asaas'] as const;
export type PaymentProviderName = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_METHODS = ['pix'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface Payment {
  id: string;
  orderId: string;
  provider: PaymentProviderName;
  /** Id da cobrança no gateway, gravado por nós no checkout. UNIQUE no banco. */
  providerRef: string;
  method: PaymentMethod;
  amountCents: number;
  status: PaymentStatus;
  createdAt: Date;
  paidAt: Date | null;
  /**
   * Dados do Pix para mostrar de novo a mesma cobrança (clique duplo, recarregar a tela)
   * sem chamar o gateway. Não são dados pessoais: o código Pix traz o recebedor (nós),
   * o valor e o id da transação, nada de quem paga. `null` em registros antigos.
   */
  pixCopyPaste: string | null;
  pixQrPngBase64: string | null;
  /** Até quando o Pix pode ser pago (o gateway recusa depois). */
  pixExpiresAt: Date | null;
}

/**
 * Validade do Pix pedida ao gateway. Bem menor que as 48 h de retenção do pedido
 * não pago (`UNPAID_RETENTION_HOURS`): ninguém paga um Pix de um pedido já apagado.
 * 30 min dá tempo de abrir o app do banco sem deixar um código vivo por horas.
 */
export const PIX_EXPIRATION_MINUTES = 30;

/** O que a API do gateway diz sobre uma cobrança (resposta de `getCharge`). */
export interface ChargeStatus {
  providerRef: string;
  status: PaymentStatus;
  amountCents: number;
  paidAt: Date | null;
}

/**
 * "Pago" quer dizer: a cobrança é a que nós criamos, está paga e no valor certo.
 * O webhook só confirma o pedido se isto for `true`. Valor parcial ou diferente
 * não libera o documento.
 */
export function chargeConfirmsPayment(
  charge: ChargeStatus,
  payment: Pick<Payment, 'providerRef' | 'amountCents'>,
): boolean {
  return (
    charge.status === 'paid' &&
    charge.providerRef === payment.providerRef &&
    charge.amountCents === payment.amountCents
  );
}
