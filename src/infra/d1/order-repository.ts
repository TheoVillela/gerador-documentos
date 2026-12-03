import { and, eq, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { orders, type NewOrderRow } from '../../db/schema';
import type { Order, OrderStatus } from '../../domain/orders';
import type { ExpiredOrderRef, OrderRepository } from '../../domain/ports';
import { changesOf, type Db } from './db';
import { orderFromRow, orderToRow } from './mappers';

export class D1OrderRepository implements OrderRepository {
  constructor(private readonly db: Db) {}

  async create(order: Order): Promise<void> {
    await this.db.insert(orders).values(orderToRow(order));
  }

  async findByTokenHash(tokenHash: string): Promise<Order | null> {
    const row = await this.db.query.orders.findFirst({ where: eq(orders.tokenHash, tokenHash) });
    return row ? orderFromRow(row) : null;
  }

  async findById(id: string): Promise<Order | null> {
    const row = await this.db.query.orders.findFirst({ where: eq(orders.id, id) });
    return row ? orderFromRow(row) : null;
  }

  markAwaitingPayment(id: string): Promise<boolean> {
    return this.compareAndSet(id, 'draft', { status: 'awaiting_payment' });
  }

  markDelivered(id: string, pdfKey: string): Promise<boolean> {
    return this.compareAndSet(id, 'paid', { status: 'delivered', pdfKey });
  }

  async listExpired(now: Date, limit: number): Promise<ExpiredOrderRef[]> {
    return this.db
      .select({ id: orders.id, pdfKey: orders.pdfKey })
      .from(orders)
      .where(
        and(
          lte(orders.expiresAt, now),
          or(isNotNull(orders.formData), isNotNull(orders.email), isNotNull(orders.pdfKey)),
        ),
      )
      .orderBy(orders.expiresAt)
      .limit(limit);
  }

  async erasePersonalData(id: string, expectedPdfKey: string | null): Promise<boolean> {
    const result = await this.db
      .update(orders)
      .set({ formData: null, email: null, pdfKey: null, status: 'expired' })
      .where(
        and(
          eq(orders.id, id),
          expectedPdfKey === null ? isNull(orders.pdfKey) : eq(orders.pdfKey, expectedPdfKey),
        ),
      );
    return changesOf(result) === 1;
  }

  /** `UPDATE ... WHERE id = ? AND status = <from>`: só muda se ninguém mudou antes. */
  private async compareAndSet(
    id: string,
    from: OrderStatus,
    values: Partial<NewOrderRow>,
  ): Promise<boolean> {
    const result = await this.db
      .update(orders)
      .set(values)
      .where(and(eq(orders.id, id), eq(orders.status, from)));
    return changesOf(result) === 1;
  }
}
