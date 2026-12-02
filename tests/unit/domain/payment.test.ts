import { describe, expect, it } from 'vitest';
import { chargeConfirmsPayment, type ChargeStatus } from '../../../src/domain/payments/payment';

const payment = { providerRef: 'mp_123', amountCents: 990 };

function charge(overrides: Partial<ChargeStatus> = {}): ChargeStatus {
  return {
    providerRef: 'mp_123',
    status: 'paid',
    amountCents: 990,
    paidAt: new Date('2026-01-15T12:05:00.000Z'),
    ...overrides,
  };
}

describe('chargeConfirmsPayment', () => {
  it('confirma quando a cobrança é a nossa, está paga e no valor certo', () => {
    expect(chargeConfirmsPayment(charge(), payment)).toBe(true);
  });

  it.each(['pending', 'failed', 'refunded'] as const)(
    'não confirma cobrança com status %s',
    (status) => {
      expect(chargeConfirmsPayment(charge({ status }), payment)).toBe(false);
    },
  );

  it.each([
    ['valor parcial', 1],
    ['valor menor', 989],
    ['valor maior', 991],
    ['valor zero', 0],
  ])('não confirma %s', (_caso, amountCents) => {
    expect(chargeConfirmsPayment(charge({ amountCents }), payment)).toBe(false);
  });

  it('não confirma cobrança de outro providerRef (outro pedido)', () => {
    expect(chargeConfirmsPayment(charge({ providerRef: 'mp_999' }), payment)).toBe(false);
  });
});
