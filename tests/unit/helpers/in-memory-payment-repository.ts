import type { Payment } from '../../../src/domain/payments/payment';
import type {
  ConfirmPaymentResult,
  PaymentRepository,
  StuckDeliveryRef,
} from '../../../src/domain/ports';
import type { InMemoryOrderRepository } from './in-memory-order-repository';

/**
 * Repositório de pagamentos em memória, para testes de unidade e de API.
 * Guarda cópias e aplica o UNIQUE de `providerRef`, como o D1.
 * `confirmPayment` precisa do repositório de pedidos (passe no construtor): imita a
 * transação do D1 (pagamento e pedido mudam juntos, sem `await` no meio).
 */
export class InMemoryPaymentRepository implements PaymentRepository {
  private readonly rows: Payment[] = [];

  constructor(private readonly orders?: InMemoryOrderRepository) {}

  async create(payment: Payment): Promise<void> {
    if (!(await this.createIfNew(payment))) {
      throw new Error('UNIQUE constraint failed: payments.provider_ref');
    }
  }

  async createIfNew(payment: Payment): Promise<boolean> {
    if (this.rows.some((p) => p.providerRef === payment.providerRef)) return false;
    this.rows.push(structuredClone(payment));
    return true;
  }

  async findByProviderRef(providerRef: string): Promise<Payment | null> {
    const row = this.rows.find((p) => p.providerRef === providerRef);
    return row ? structuredClone(row) : null;
  }

  async listByOrderId(orderId: string): Promise<Payment[]> {
    return this.rows.filter((p) => p.orderId === orderId).map((p) => structuredClone(p));
  }

  /** Calls recebidas, em ordem (o teste confere que nada confirmou). */
  readonly confirmCalls: { providerRef: string; paidAt: Date }[] = [];

  async confirmPayment(providerRef: string, paidAt: Date): Promise<ConfirmPaymentResult> {
    this.confirmCalls.push({ providerRef, paidAt: new Date(paidAt) });
    if (!this.orders) throw new Error('InMemoryPaymentRepository needs the orders repository');
    const payment = this.rows.find((p) => p.providerRef === providerRef);
    if (!payment) return 'unknown_payment';
    if (payment.status === 'paid') return 'already_processed';
    if (payment.status !== 'pending') return 'payment_not_pending';
    payment.status = 'paid';
    payment.paidAt = new Date(paidAt);
    return this.orders.markPaidIfAwaiting(payment.orderId, payment.amountCents);
  }

  async listStuckDeliveries(paidBefore: Date, limit: number): Promise<StuckDeliveryRef[]> {
    if (!this.orders) throw new Error('InMemoryPaymentRepository needs the orders repository');
    const found: StuckDeliveryRef[] = [];
    const candidates = this.rows
      .filter((p) => p.status === 'paid' && p.paidAt !== null && p.paidAt <= paidBefore)
      .sort((a, b) => (a.paidAt?.getTime() ?? 0) - (b.paidAt?.getTime() ?? 0));
    for (const payment of candidates) {
      const order = await this.orders.findById(payment.orderId);
      if (order?.status === 'paid' && payment.paidAt) {
        found.push({ orderId: payment.orderId, paidAt: new Date(payment.paidAt) });
      }
    }
    return found.slice(0, limit);
  }

  /** Para os testes: todos os pagamentos gravados (cópias). */
  all(): Payment[] {
    return this.rows.map((p) => structuredClone(p));
  }

  /** Para os testes: grava um pagamento direto. */
  seed(payment: Payment): void {
    this.rows.push(structuredClone(payment));
  }
}
