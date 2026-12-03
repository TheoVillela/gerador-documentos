import type { Order } from '../../../src/domain/orders';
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
      if (row.tokenHash === tokenHash) return structuredClone(row);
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

  async markDelivered(id: string, pdfKey: string): Promise<boolean> {
    return this.compareAndSet(id, 'paid', { status: 'delivered', pdfKey });
  }

  async listExpired(now: Date, limit: number): Promise<ExpiredOrderRef[]> {
    return [...this.rows.values()]
      .filter(
        (o) =>
          o.expiresAt.getTime() <= now.getTime() &&
          (o.formData !== null || o.email !== null || o.pdfKey !== null),
      )
      .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
      .slice(0, limit)
      .map((o) => ({ id: o.id, pdfKey: o.pdfKey }));
  }

  async erasePersonalData(id: string, expectedPdfKey: string | null): Promise<boolean> {
    const row = this.rows.get(id);
    if (!row || row.pdfKey !== expectedPdfKey) return false;
    this.rows.set(id, { ...row, formData: null, email: null, pdfKey: null, status: 'expired' });
    return true;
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
