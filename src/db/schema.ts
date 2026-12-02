import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Schema do banco (Cloudflare D1 / SQLite).
 * Modelo: docs/architecture.md, seção 3.
 *
 * Depois de mudar este arquivo:
 *   npm run db:generate      → cria a migration em src/db/migrations
 *   npm run db:migrate:local → aplica no banco local do `npm run dev`
 */

// TODO (T02): mover estas listas para src/domain, que passa a ser a fonte da verdade dos estados.
export const ORDER_STATUSES = [
  'draft',
  'awaiting_payment',
  'paid',
  'delivered',
  'expired',
] as const;
export const PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'refunded'] as const;
export const PAYMENT_PROVIDERS = ['mercadopago', 'asaas'] as const;
export const PAYMENT_METHODS = ['pix'] as const;

/** Monta `coluna IN ('a', 'b', ...)` para as restrições CHECK. */
function oneOf(column: string, values: readonly string[]) {
  return sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);
}

export const orders = sqliteTable(
  'orders',
  {
    id: text('id').primaryKey(), // uuid
    // Hash (SHA-256) do token secreto do link. O token puro nunca é gravado.
    tokenHash: text('token_hash').notNull().unique(),
    templateId: text('template_id').notNull(),
    templateVersion: integer('template_version').notNull(),
    // Dados pessoais: ficam nulos depois da limpeza de 30 dias (LGPD).
    formData: text('form_data', { mode: 'json' }).$type<Record<string, unknown>>(),
    email: text('email'),
    priceCents: integer('price_cents').notNull(),
    status: text('status', { enum: ORDER_STATUSES }).notNull().default('draft'),
    pdfKey: text('pdf_key'), // chave do PDF final no R2
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [
    index('orders_expires_at_idx').on(t.expiresAt), // usado pelo cron de limpeza
    check('orders_status_check', oneOf('status', ORDER_STATUSES)),
    check('orders_price_check', sql`${t.priceCents} >= 0`),
    check('orders_template_version_check', sql`${t.templateVersion} >= 1`),
  ],
);

export const payments = sqliteTable(
  'payments',
  {
    id: text('id').primaryKey(), // uuid
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    provider: text('provider', { enum: PAYMENT_PROVIDERS }).notNull(),
    // Id da cobrança no gateway. UNIQUE = base da idempotência do webhook:
    // o mesmo pagamento nunca é registrado duas vezes.
    providerRef: text('provider_ref').notNull().unique(),
    method: text('method', { enum: PAYMENT_METHODS }).notNull().default('pix'),
    amountCents: integer('amount_cents').notNull(),
    status: text('status', { enum: PAYMENT_STATUSES }).notNull().default('pending'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    paidAt: integer('paid_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('payments_order_id_idx').on(t.orderId),
    check('payments_status_check', oneOf('status', PAYMENT_STATUSES)),
    check('payments_provider_check', oneOf('provider', PAYMENT_PROVIDERS)),
    check('payments_method_check', oneOf('method', PAYMENT_METHODS)),
    check('payments_amount_check', sql`${t.amountCents} > 0`),
  ],
);

export type Order = typeof orders.$inferSelect;
export type NewOrder = typeof orders.$inferInsert;
export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;
