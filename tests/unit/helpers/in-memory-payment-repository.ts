import type { Payment } from '../../../src/domain/payments/payment';
import type { ConfirmPaymentResult, PaymentRepository } from '../../../src/domain/ports';

/**
 * Repositório de pagamentos em memória, para testes de unidade e de API.
 * Guarda cópias e aplica o UNIQUE de `providerRef`, como o D1.
 * `confirmPayment` não é usado pelo checkout: só o necessário para cumprir a porta.
 */
export class InMemoryPaymentRepository implements PaymentRepository {
  private readonly rows: Payment[] = [];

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

  async confirmPayment(): Promise<ConfirmPaymentResult> {
    throw new Error('confirmPayment is not used by these tests');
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
