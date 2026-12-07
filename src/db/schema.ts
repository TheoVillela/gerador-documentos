import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { ORDER_STATUSES } from '../domain/orders';
import { PAYMENT_METHODS, PAYMENT_PROVIDERS, PAYMENT_STATUSES } from '../domain/payments/payment';

/**
 * Schema do banco (Cloudflare D1 / SQLite).
 * Modelo: docs/architecture.md, seção 3.
 *
 * Depois de mudar este arquivo:
 *   npm run db:generate      → cria a migration em src/db/migrations
 *   npm run db:migrate:local → aplica no banco local do `npm run dev`
 */

// As listas de status vêm de src/domain (fonte da verdade); o banco só as aplica nos CHECKs.

/**
 * Monta `coluna IN ('a', 'b', ...)` para as restrições CHECK.
 * Usa `sql.raw`: só com constantes do código, NUNCA com valor vindo de fora (SQL injection).
 */
function oneOf(column: string, values: readonly string[]) {
  return sql.raw(`${column} IN (${values.map((v) => `'${v}'`).join(', ')})`);
}

export const orders = sqliteTable(
  'orders',
  {
    id: text('id').primaryKey(), // uuid
    // Hash (SHA-256) do token secreto do link. O token puro nunca é gravado.
    tokenHash: text('token_hash').notNull().unique(),
    // Hash (SHA-256) do segundo token, o do link mandado por e-mail depois do pagamento.
    // Nulo até o e-mail sair (e de novo depois da limpeza LGPD). Gravado com compare-and-set
    // "só se nulo": é o que garante um e-mail só por pedido.
    emailTokenHash: text('email_token_hash').unique(),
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
    index('orders_status_idx').on(t.status), // alerta de entrega parada (status = 'paid')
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
    // Pix da cobrança, para devolver a MESMA cobrança num checkout repetido sem chamar o
    // gateway. Não são dados pessoais (o código Pix traz o recebedor, o valor e o id da
    // transação, nada de quem paga); por isso a limpeza LGPD não mexe neles.
    pixCopyPaste: text('pix_copy_paste'),
    pixQrPngBase64: text('pix_qr_png_base64'),
    pixExpiresAt: integer('pix_expires_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    index('payments_order_id_idx').on(t.orderId),
    check('payments_status_check', oneOf('status', PAYMENT_STATUSES)),
    check('payments_provider_check', oneOf('provider', PAYMENT_PROVIDERS)),
    check('payments_method_check', oneOf('method', PAYMENT_METHODS)),
    check('payments_amount_check', sql`${t.amountCents} > 0`),
  ],
);

export type OrderRow = typeof orders.$inferSelect;
export type NewOrderRow = typeof orders.$inferInsert;
export type PaymentRow = typeof payments.$inferSelect;
export type NewPaymentRow = typeof payments.$inferInsert;
