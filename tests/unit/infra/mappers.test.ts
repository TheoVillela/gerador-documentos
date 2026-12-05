import { describe, expect, it } from 'vitest';
import type { OrderRow, PaymentRow } from '../../../src/db/schema';
import type { Order } from '../../../src/domain/orders';
import type { Payment } from '../../../src/domain/payments/payment';
import {
  orderFromRow,
  orderToRow,
  paymentFromRow,
  paymentToRow,
} from '../../../src/infra/d1/mappers';

// Dados fictícios.
const pedido: Order = {
  id: '6f1c0e9a-0000-4000-8000-000000000001',
  tokenHash: 'a'.repeat(64),
  emailTokenHash: 'b'.repeat(64),
  templateId: 'recibo',
  templateVersion: 3,
  formData: { pagador: 'Joana Exemplo', itens: [{ valorCentavos: 1000 }], obs: 'Ação "ç"' },
  email: 'joana.exemplo@example.com',
  priceCents: 1490,
  status: 'delivered',
  pdfKey: 'pdf/abc.pdf',
  createdAt: new Date('2026-12-02T12:00:00.000Z'),
  expiresAt: new Date('2027-01-01T12:00:00.000Z'),
};

const pagamento: Payment = {
  id: '6f1c0e9a-0000-4000-8000-000000000002',
  orderId: pedido.id,
  provider: 'asaas',
  providerRef: 'pix-ref-ficticia',
  method: 'pix',
  amountCents: 1490,
  status: 'paid',
  createdAt: new Date('2026-12-02T12:00:00.000Z'),
  paidAt: new Date('2026-12-02T12:05:00.000Z'),
  pixCopyPaste: '00020126ficticio6304ABCD',
  pixQrPngBase64: 'iVBORw0KGgo=',
  pixExpiresAt: new Date('2026-12-02T12:30:00.000Z'),
};

describe('mappers banco ↔ domínio', () => {
  describe('pedido', () => {
    it('orderToRow seguido de orderFromRow devolve o mesmo pedido', () => {
      const row = orderToRow(pedido) as OrderRow;

      expect(orderFromRow(row)).toEqual(pedido);
    });

    it('ida e volta preserva um pedido já apagado (campos pessoais null)', () => {
      const apagado: Order = {
        ...pedido,
        formData: null,
        email: null,
        pdfKey: null,
        status: 'expired',
      };

      expect(orderFromRow(orderToRow(apagado) as OrderRow)).toEqual(apagado);
    });

    it('formData undefined na linha vira null no domínio', () => {
      const row = { ...orderToRow(pedido), formData: undefined } as unknown as OrderRow;

      expect(orderFromRow(row).formData).toBeNull();
    });

    it('não copia colunas extras da linha para o domínio', () => {
      const row = { ...orderToRow(pedido), colunaNova: 'x' } as unknown as OrderRow;

      expect(Object.keys(orderFromRow(row)).sort()).toEqual(Object.keys(pedido).sort());
    });
  });

  describe('pagamento', () => {
    it('paymentToRow seguido de paymentFromRow devolve o mesmo pagamento', () => {
      const row = paymentToRow(pagamento) as PaymentRow;

      expect(paymentFromRow(row)).toEqual(pagamento);
    });

    it('ida e volta preserva pagamento pendente (paidAt null)', () => {
      const pendente: Payment = { ...pagamento, status: 'pending', paidAt: null };

      expect(paymentFromRow(paymentToRow(pendente) as PaymentRow)).toEqual(pendente);
    });

    it('ida e volta preserva registro antigo sem dados do Pix (null)', () => {
      const antigo: Payment = {
        ...pagamento,
        pixCopyPaste: null,
        pixQrPngBase64: null,
        pixExpiresAt: null,
      };

      expect(paymentFromRow(paymentToRow(antigo) as PaymentRow)).toEqual(antigo);
    });
  });
});
