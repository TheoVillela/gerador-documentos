import { and, asc, eq, inArray } from 'drizzle-orm';
import { orders, payments } from '../../db/schema';
import type { Payment } from '../../domain/payments/payment';
import type { ConfirmPaymentResult, PaymentRepository } from '../../domain/ports';
import { changesOf, type Db } from './db';
import { paymentFromRow, paymentToRow } from './mappers';

export class D1PaymentRepository implements PaymentRepository {
  constructor(private readonly db: Db) {}

  async create(payment: Payment): Promise<void> {
    await this.db.insert(payments).values(paymentToRow(payment));
  }

  /**
   * `INSERT ... ON CONFLICT (provider_ref) DO NOTHING`: o UNIQUE do banco decide quem
   * grava primeiro numa corrida, sem ler antes (ler e depois gravar teria uma janela).
   */
  async createIfNew(payment: Payment): Promise<boolean> {
    const result = await this.db
      .insert(payments)
      .values(paymentToRow(payment))
      .onConflictDoNothing({ target: payments.providerRef });
    return changesOf(result) === 1;
  }

  async listByOrderId(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query.payments.findMany({
      where: eq(payments.orderId, orderId),
      orderBy: [asc(payments.createdAt), asc(payments.id)],
    });
    return rows.map(paymentFromRow);
  }

  async findByProviderRef(providerRef: string): Promise<Payment | null> {
    const row = await this.db.query.payments.findFirst({
      where: eq(payments.providerRef, providerRef),
    });
    return row ? paymentFromRow(row) : null;
  }

  /**
   * Dois UPDATEs num `batch` (o D1 roda o batch numa transação), NESTA ordem:
   * 1. pedido `awaiting_payment → paid`, só se o pagamento dele ainda estiver `pending`
   *    (ou seja, só a primeira chamada para este `providerRef` pode mexer no pedido) e se
   *    `payments.amount_cents = orders.price_cents` (subconsulta correlacionada; o caso de
   *    uso já conferiu o valor pago contra `amount_cents`, isto fecha o elo até o pedido);
   * 2. pagamento `pending → paid` (o dinheiro entrou: o registro reflete isso).
   * A ordem importa: se o pedido checasse o pagamento depois do passo 2, um webhook
   * repetido (pagamento já `paid`) poderia mudar o pedido e devolver `already_processed`.
   */
  async confirmPayment(providerRef: string, paidAt: Date): Promise<ConfirmPaymentResult> {
    const pendingPaymentOrderIds = this.db
      .select({ id: payments.orderId })
      .from(payments)
      .where(
        and(
          eq(payments.providerRef, providerRef),
          eq(payments.status, 'pending'),
          eq(payments.amountCents, orders.priceCents),
        ),
      );

    const [orderResult, paymentResult] = await this.db.batch([
      this.db
        .update(orders)
        .set({ status: 'paid' })
        .where(
          and(eq(orders.status, 'awaiting_payment'), inArray(orders.id, pendingPaymentOrderIds)),
        ),
      this.db
        .update(payments)
        .set({ status: 'paid', paidAt })
        .where(and(eq(payments.providerRef, providerRef), eq(payments.status, 'pending'))),
    ]);

    if (changesOf(paymentResult) === 1) {
      if (changesOf(orderResult) === 1) return 'confirmed';
      // Caminho raro: lê o pedido só para dizer o porquê (valor divergente ou status).
      return (await this.orderPriceDiffers(providerRef)) ? 'price_mismatch' : 'order_not_payable';
    }

    // Nada mudou: lê o pagamento só para dizer o porquê (caminho raro).
    const payment = await this.findByProviderRef(providerRef);
    if (!payment) return 'unknown_payment';
    return payment.status === 'paid' ? 'already_processed' : 'payment_not_pending';
  }

  /** O pedido ainda aguardava pagamento, mas com `price_cents` diferente do pagamento? */
  private async orderPriceDiffers(providerRef: string): Promise<boolean> {
    const payment = await this.findByProviderRef(providerRef);
    if (!payment) return false;
    const order = await this.db.query.orders.findFirst({
      where: eq(orders.id, payment.orderId),
      columns: { status: true, priceCents: true },
    });
    return order?.status === 'awaiting_payment' && order.priceCents !== payment.amountCents;
  }
}
