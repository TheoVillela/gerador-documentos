import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { orders, type NewOrderRow } from '../../db/schema';
import {
  UNPAID_RETENTION_HOURS,
  UNPAID_STATUSES,
  type Order,
  type OrderStatus,
} from '../../domain/orders';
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

  /** Compare-and-set nos status não pagos: depois da limpeza (`expired`) não grava. */
  async saveCheckoutEmail(id: string, email: string): Promise<boolean> {
    const result = await this.db
      .update(orders)
      .set({ email })
      .where(and(eq(orders.id, id), inArray(orders.status, [...UNPAID_STATUSES])));
    return changesOf(result) === 1;
  }

  markDelivered(id: string, pdfKey: string): Promise<boolean> {
    return this.compareAndSet(id, 'paid', { status: 'delivered', pdfKey });
  }

  /**
   * Mesmo critério de `isExpired` (src/domain/orders.ts), em SQL:
   * `expires_at <= now` OU (não pago E `created_at <= now - 48 h`) OU `status = 'expired'`.
   * O último caso é defesa em profundidade: um `expired` que ainda tenha dado (não
   * deveria existir) também é limpo.
   * Paginação por id (chave primária): ver a porta em src/domain/ports.ts.
   */
  async listExpired(now: Date, limit: number, afterId?: string): Promise<ExpiredOrderRef[]> {
    const unpaidCutoff = new Date(now.getTime() - UNPAID_RETENTION_HOURS * 60 * 60 * 1000);
    return this.db
      .select({ id: orders.id, status: orders.status, pdfKey: orders.pdfKey })
      .from(orders)
      .where(
        and(
          or(
            lte(orders.expiresAt, now),
            and(inArray(orders.status, [...UNPAID_STATUSES]), lte(orders.createdAt, unpaidCutoff)),
            eq(orders.status, 'expired'),
          ),
          or(isNotNull(orders.formData), isNotNull(orders.email), isNotNull(orders.pdfKey)),
          afterId === undefined ? undefined : gt(orders.id, afterId),
        ),
      )
      .orderBy(asc(orders.id))
      .limit(limit);
  }

  async erasePersonalData(expected: ExpiredOrderRef): Promise<boolean> {
    const result = await this.db
      .update(orders)
      .set({ formData: null, email: null, pdfKey: null, status: 'expired' })
      .where(
        and(
          eq(orders.id, expected.id),
          eq(orders.status, expected.status),
          expected.pdfKey === null ? isNull(orders.pdfKey) : eq(orders.pdfKey, expected.pdfKey),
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
