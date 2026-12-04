import { newDraftOrder, type Order } from '../../../src/domain/orders';
import type { Payment } from '../../../src/domain/payments/payment';
import { generateToken, hashToken } from '../../../src/domain/token';

// Dados fictícios. Nunca use dados reais em testes.
export const AGORA = new Date('2026-12-02T12:00:00.000Z');

/** Pedido em `draft` com token real (só o hash vai para o banco). */
export async function pedidoFicticio(
  overrides: Partial<Order> = {},
  now: Date = AGORA,
): Promise<Order> {
  const tokenHash = await hashToken(generateToken());
  const order = newDraftOrder({
    id: crypto.randomUUID(),
    tokenHash,
    templateId: 'recibo',
    templateVersion: 2,
    formData: {
      pagador: 'Joana Exemplo da Silva',
      cpf: '529.982.247-25', // CPF de exemplo (dígito válido, fictício)
      endereco: 'Rua Inventada, 123, Ap. 4 - Bairro Imaginário',
      valorCentavos: 15000,
      observacao: 'Ação & "aspas" <b>não</b> é HTML — ç ã é',
    },
    email: 'joana.exemplo@example.com',
    priceCents: 1490,
    now,
  });
  return { ...order, ...overrides };
}

export function pagamentoFicticio(orderId: string, overrides: Partial<Payment> = {}): Payment {
  return {
    id: crypto.randomUUID(),
    orderId,
    provider: 'mercadopago',
    providerRef: `pix-${crypto.randomUUID()}`,
    method: 'pix',
    amountCents: 1490,
    status: 'pending',
    createdAt: AGORA,
    paidAt: null,
    pixCopyPaste: '00020126580014br.gov.bcb.pix0136ficticio5204000053039865802BR6304ABCD',
    pixQrPngBase64:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    pixExpiresAt: new Date(AGORA.getTime() + 30 * 60 * 1000),
    ...overrides,
  };
}
