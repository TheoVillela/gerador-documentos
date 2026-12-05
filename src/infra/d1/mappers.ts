/**
 * Fronteira banco ↔ domínio: converte as linhas do Drizzle (`*Row`) nos tipos do domínio.
 * O resto do código só conhece `Order` e `Payment`.
 */
import type { NewOrderRow, NewPaymentRow, OrderRow, PaymentRow } from '../../db/schema';
import type { Order } from '../../domain/orders';
import type { Payment } from '../../domain/payments/payment';

export function orderFromRow(row: OrderRow): Order {
  return {
    id: row.id,
    tokenHash: row.tokenHash,
    emailTokenHash: row.emailTokenHash,
    templateId: row.templateId,
    templateVersion: row.templateVersion,
    formData: row.formData ?? null,
    email: row.email,
    priceCents: row.priceCents,
    status: row.status,
    pdfKey: row.pdfKey,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}

export function orderToRow(order: Order): NewOrderRow {
  return {
    id: order.id,
    tokenHash: order.tokenHash,
    emailTokenHash: order.emailTokenHash,
    templateId: order.templateId,
    templateVersion: order.templateVersion,
    formData: order.formData,
    email: order.email,
    priceCents: order.priceCents,
    status: order.status,
    pdfKey: order.pdfKey,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
  };
}

export function paymentFromRow(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.orderId,
    provider: row.provider,
    providerRef: row.providerRef,
    method: row.method,
    amountCents: row.amountCents,
    status: row.status,
    createdAt: row.createdAt,
    paidAt: row.paidAt,
    pixCopyPaste: row.pixCopyPaste,
    pixQrPngBase64: row.pixQrPngBase64,
    pixExpiresAt: row.pixExpiresAt,
  };
}

export function paymentToRow(payment: Payment): NewPaymentRow {
  return {
    id: payment.id,
    orderId: payment.orderId,
    provider: payment.provider,
    providerRef: payment.providerRef,
    method: payment.method,
    amountCents: payment.amountCents,
    status: payment.status,
    createdAt: payment.createdAt,
    paidAt: payment.paidAt,
    pixCopyPaste: payment.pixCopyPaste,
    pixQrPngBase64: payment.pixQrPngBase64,
    pixExpiresAt: payment.pixExpiresAt,
  };
}
