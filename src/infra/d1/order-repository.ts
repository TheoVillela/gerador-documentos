import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { orders, type NewOrderRow } from '../../db/schema';
import {
  PAID_STATUSES,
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

  /**
   * Uma consulta só, com os dois índices UNIQUE: nem o tempo diz qual token era.
   * Se um hash casasse com o `token_hash` de um pedido e o `email_token_hash` de outro (só com
   * o gerador repetindo 256 bits), a preferência é explícita: ganha o dono do `token_hash`,
   * sem depender da ordem em que o SQLite devolve as linhas. `findFirst` já põe `LIMIT 1`.
   */
  async findByTokenHash(tokenHash: string): Promise<Order | null> {
    const row = await this.db.query.orders.findFirst({
      where: or(eq(orders.tokenHash, tokenHash), eq(orders.emailTokenHash, tokenHash)),
      orderBy: sql`(${orders.tokenHash} = ${tokenHash}) DESC`,
    });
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

  /** Compare-and-set: só grava se ainda nulo e o pedido estiver pago (ver a porta). */
  async setEmailTokenHash(id: string, emailTokenHash: string): Promise<boolean> {
    const result = await this.db
      .update(orders)
      .set({ emailTokenHash })
      .where(
        and(
          eq(orders.id, id),
          isNull(orders.emailTokenHash),
          inArray(orders.status, [...PAID_STATUSES]),
        ),
      );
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
      .set({
        formData: null,
        email: null,
        pdfKey: null,
        emailTokenHash: null,
        status: 'expired',
      })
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
