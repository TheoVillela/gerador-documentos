import { isExpired, PAID_STATUSES, UNPAID_STATUSES, type Order } from '../../../src/domain/orders';
import type { ExpiredOrderRef, OrderRepository } from '../../../src/domain/ports';

/**
 * Repositório de pedidos em memória, para testes de unidade e de API.
 * Guarda cópias (estruturadas) para o teste não alterar o "banco" por fora,
 * e recusa `tokenHash` repetido como a restrição UNIQUE do D1.
 */
export class InMemoryOrderRepository implements OrderRepository {
  private readonly rows = new Map<string, Order>();
  /** Quando definido, `create` rejeita com este erro (simula falha do banco). */
  failOnCreate: Error | null = null;
  /** Quantas vezes `findByTokenHash` foi chamado (token mal formado não deve chegar aqui). */
  findByTokenHashCalls = 0;

  async create(order: Order): Promise<void> {
    if (this.failOnCreate) throw this.failOnCreate;
    if (this.rows.has(order.id)) throw new Error('UNIQUE constraint failed: orders.id');
    for (const row of this.rows.values()) {
      if (row.tokenHash === order.tokenHash) {
        throw new Error('UNIQUE constraint failed: orders.token_hash');
      }
    }
    this.rows.set(order.id, structuredClone(order));
  }

  async findByTokenHash(tokenHash: string): Promise<Order | null> {
    this.findByTokenHashCalls++;
    for (const row of this.rows.values()) {
      if (row.tokenHash === tokenHash || row.emailTokenHash === tokenHash) {
        return structuredClone(row);
      }
    }
    return null;
  }

  async findById(id: string): Promise<Order | null> {
    const row = this.rows.get(id);
    return row ? structuredClone(row) : null;
  }

  async markAwaitingPayment(id: string): Promise<boolean> {
    return this.compareAndSet(id, 'draft', { status: 'awaiting_payment' });
  }

  async saveCheckoutEmail(id: string, email: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || !UNPAID_STATUSES.includes(row.status)) return false;
    this.rows.set(id, { ...row, email });
    return true;
  }

  /** Quando definido, `setEmailTokenHash` rejeita com este erro (simula falha do banco). */
  failOnSetEmailTokenHash: Error | null = null;

  async setEmailTokenHash(id: string, emailTokenHash: string): Promise<boolean> {
    if (this.failOnSetEmailTokenHash) throw this.failOnSetEmailTokenHash;
    const row = this.rows.get(id);
    if (!row || row.emailTokenHash !== null || !PAID_STATUSES.includes(row.status)) return false;
    for (const other of this.rows.values()) {
      if (other.emailTokenHash === emailTokenHash) {
        throw new Error('UNIQUE constraint failed: orders.email_token_hash');
      }
    }
    this.rows.set(id, { ...row, emailTokenHash });
    return true;
  }

  async markDelivered(id: string, pdfKey: string): Promise<boolean> {
    return this.compareAndSet(id, 'paid', { status: 'delivered', pdfKey });
  }

  /** Quando definido, `erasePersonalData` rejeita com este erro (simula falha do banco). */
  failOnErase: Error | null = null;
  /** Ids passados ao `erasePersonalData`, em ordem. */
  eraseCalls: string[] = [];

  async listExpired(now: Date, limit: number, afterId?: string): Promise<ExpiredOrderRef[]> {
    return [...this.rows.values()]
      .filter(
        (o) =>
          (afterId === undefined || o.id > afterId) &&
          isExpired(o, now) &&
          (o.formData !== null || o.email !== null || o.pdfKey !== null),
      )
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit)
      .map((o) => ({ id: o.id, status: o.status, pdfKey: o.pdfKey }));
  }

  async erasePersonalData(expected: ExpiredOrderRef): Promise<boolean> {
    this.eraseCalls.push(expected.id);
    if (this.failOnErase) throw this.failOnErase;
    const row = this.rows.get(expected.id);
    if (!row || row.status !== expected.status || row.pdfKey !== expected.pdfKey) return false;
    this.rows.set(expected.id, {
      ...row,
      formData: null,
      email: null,
      pdfKey: null,
      emailTokenHash: null,
      status: 'expired',
    });
    return true;
  }

  /**
   * Para o `InMemoryPaymentRepository.confirmPayment`: `awaiting_payment → paid` só se o
   * preço bater com o valor do pagamento, síncrono (como a transação do D1).
   */
  markPaidIfAwaiting(
    id: string,
    amountCents: number,
  ): 'confirmed' | 'order_not_payable' | 'price_mismatch' {
    const row = this.rows.get(id);
    if (row?.status === 'awaiting_payment' && row.priceCents !== amountCents) {
      return 'price_mismatch';
    }
    return this.compareAndSet(id, 'awaiting_payment', { status: 'paid' })
      ? 'confirmed'
      : 'order_not_payable';
  }

  /** Para os testes: todos os pedidos gravados (cópias). */
  all(): Order[] {
    return [...this.rows.values()].map((o) => structuredClone(o));
  }

  /** Para os testes: grava um pedido direto, sem passar pelo caso de uso. */
  seed(order: Order): void {
    this.rows.set(order.id, structuredClone(order));
  }

  private compareAndSet(id: string, from: Order['status'], patch: Partial<Order>): boolean {
    const row = this.rows.get(id);
    if (!row || row.status !== from) return false;
    this.rows.set(id, { ...row, ...patch });
    return true;
  }
}
