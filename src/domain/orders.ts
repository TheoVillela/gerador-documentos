/**
 * Pedido: estados, transições e prazo de retenção.
 * Fonte da verdade dos status (o schema do banco importa daqui).
 */

export const ORDER_STATUSES = [
  'draft',
  'awaiting_payment',
  'paid',
  'delivered',
  'expired',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Pedido pago: dados pessoais e PDF são apagados depois deste prazo (LGPD). */
export const RETENTION_DAYS = 30;
/**
 * Pedido não pago (`draft`/`awaiting_payment`): `formData` e e-mail são apagados
 * depois deste prazo, contado da criação. Quem viu a prévia e desistiu não deixa
 * dado guardado por um mês. A validade do Pix tem de ser bem menor que isto.
 */
export const UNPAID_RETENTION_HOURS = 48;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Status em que ninguém pagou ainda: valem as 48 h, não os 30 dias. */
export const UNPAID_STATUSES: readonly OrderStatus[] = ['draft', 'awaiting_payment'];

/** Status com o pagamento já confirmado (com ou sem o PDF entregue). */
export const PAID_STATUSES: readonly OrderStatus[] = ['paid', 'delivered'];

/**
 * Transições permitidas. Tudo que não está aqui é rejeitado.
 * `expired` é terminal: depois da limpeza de 30 dias o pedido não volta.
 *
 * Casos que NÃO são transição (decididos aqui para não virar gambiarra depois):
 * - Pix venceu e a pessoa pede outro QR Code: o checkout aceita `draft` ou
 *   `awaiting_payment`, cria uma cobrança nova e só muda o status se vier de `draft`.
 * - Webhook de pagamento chega com o pedido já `expired`: o pedido não volta;
 *   o caso de uso registra o pagamento, loga erro e o estorno é manual.
 */
const TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  draft: ['awaiting_payment', 'expired'],
  awaiting_payment: ['paid', 'expired'],
  paid: ['delivered', 'expired'],
  delivered: ['expired'],
  expired: [],
};

export interface Order {
  id: string;
  /** SHA-256 (hex) do token do link. O token puro nunca é guardado. */
  tokenHash: string;
  /**
   * SHA-256 (hex) do segundo token, o do link mandado por e-mail depois do pagamento
   * (`sendOrderLink`). `null` até o e-mail sair e depois da limpeza LGPD. Abre o mesmo
   * pedido que o token da aba, com o mesmo prazo.
   */
  emailTokenHash: string | null;
  templateId: string;
  templateVersion: number;
  /** Dados pessoais: `null` depois da limpeza. */
  formData: Record<string, unknown> | null;
  email: string | null;
  priceCents: number;
  status: OrderStatus;
  pdfKey: string | null;
  createdAt: Date;
  expiresAt: Date;
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: OrderStatus,
    readonly to: OrderStatus,
  ) {
    super(`Invalid order transition: ${from} -> ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Devolve o novo status ou lança `InvalidTransitionError`. */
export function transition(from: OrderStatus, to: OrderStatus): OrderStatus {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
  return to;
}

export function computeExpiresAt(createdAt: Date): Date {
  return new Date(createdAt.getTime() + RETENTION_DAYS * DAY_MS);
}

export type RetentionFields = Pick<Order, 'status' | 'createdAt' | 'expiresAt'>;

/**
 * Até quando o pedido guarda dados pessoais. Não pago: 48 h depois da criação
 * (ou `expiresAt`, se vier antes). Pago/entregue: `expiresAt` (30 dias).
 * O mesmo critério está no SQL do `listExpired` (src/infra/d1/order-repository.ts).
 */
export function retentionDeadline(order: RetentionFields): Date {
  if (!UNPAID_STATUSES.includes(order.status)) return order.expiresAt;
  const unpaidDeadline = order.createdAt.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS;
  return new Date(Math.min(unpaidDeadline, order.expiresAt.getTime()));
}

/**
 * Venceu o prazo de retenção? (vence exatamente no prazo). `expired` é sempre vencido.
 * Usado pelo cron (via `listExpired`), pelo resumo, pela prévia e pelo download.
 */
export function isExpired(order: RetentionFields, now: Date): boolean {
  if (order.status === 'expired') return true;
  return retentionDeadline(order).getTime() <= now.getTime();
}

/** Pedido que ainda tem os dados do formulário (o que a prévia e a entrega precisam). */
export type AccessibleOrder = Order & { formData: Record<string, unknown> };

/**
 * Regra única de acesso ao conteúdo do pedido (prévia, entrega e download): dentro do
 * prazo de retenção e com os dados ainda guardados. Vencido mas ainda não limpo pelo
 * cron conta como apagado. Quem chama responde o mesmo 404 de "não existe".
 */
export function isAccessible(order: Order, now: Date): order is AccessibleOrder {
  return !isExpired(order, now) && order.formData !== null;
}

export interface NewDraftOrderInput {
  id: string;
  tokenHash: string;
  templateId: string;
  templateVersion: number;
  formData: Record<string, unknown>;
  email: string | null;
  priceCents: number;
  now: Date;
}

/** Monta um pedido novo em `draft`, com o prazo de expiração já calculado. */
export function newDraftOrder(input: NewDraftOrderInput): Order {
  if (!Number.isInteger(input.priceCents) || input.priceCents < 0) {
    throw new RangeError('priceCents must be a non-negative integer');
  }
  if (!Number.isInteger(input.templateVersion) || input.templateVersion < 1) {
    throw new RangeError('templateVersion must be an integer >= 1');
  }
  return {
    id: input.id,
    tokenHash: input.tokenHash,
    emailTokenHash: null,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    formData: input.formData,
    email: input.email,
    priceCents: input.priceCents,
    status: 'draft',
    pdfKey: null,
    createdAt: input.now,
    expiresAt: computeExpiresAt(input.now),
  };
}
