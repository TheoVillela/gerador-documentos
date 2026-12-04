import { describe, expect, it } from 'vitest';
import { newDraftOrder, type Order } from '../../../../src/domain/orders';
import type { ChargeStatus, Payment } from '../../../../src/domain/payments/payment';
import { PaymentProviderError } from '../../../../src/domain/payments/provider';
import { handlePaymentWebhook } from '../../../../src/domain/use-cases/handle-payment-webhook';
import { FakeClock } from '../../helpers/fake-clock';
import { FakePaymentProvider } from '../../helpers/fake-payment-provider';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../../helpers/in-memory-payment-repository';

const AGORA = '2026-12-04T15:00:00.000Z';
const PAGO_EM = new Date('2026-12-04T15:03:00.000Z');
const REF = 'ORDTESTWEBHOOK1';

function setup(orderStatus: Order['status'] = 'awaiting_payment') {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository(orders);
  const provider = new FakePaymentProvider();
  const clock = new FakeClock(AGORA);
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: 'hash-ficticio',
      templateId: 'recibo',
      templateVersion: 1,
      formData: { campo: 'fictício' },
      email: null,
      priceCents: 990,
      now: new Date(AGORA),
    }),
    status: orderStatus,
  };
  orders.seed(order);

  const payment = (overrides: Partial<Payment> = {}): Payment => ({
    id: crypto.randomUUID(),
    orderId: order.id,
    provider: 'mercadopago',
    providerRef: REF,
    method: 'pix',
    amountCents: 990,
    status: 'pending',
    createdAt: new Date(AGORA),
    paidAt: null,
    pixCopyPaste: '00020126BRCODEFICTICIO6304ABCD',
    pixQrPngBase64: null,
    pixExpiresAt: new Date(new Date(AGORA).getTime() + 30 * 60 * 1000),
    ...overrides,
  });

  const paidCharge = (overrides: Partial<ChargeStatus> = {}): ChargeStatus => ({
    providerRef: REF,
    status: 'paid',
    amountCents: 990,
    paidAt: PAGO_EM,
    ...overrides,
  });

  const run = (ref = REF) =>
    handlePaymentWebhook(ref, { payments, paymentProvider: provider, clock });

  return { orders, payments, provider, clock, order, payment, paidCharge, run };
}

describe('handlePaymentWebhook', () => {
  it('sucesso: confirma pagamento e pedido, com a data do gateway', async () => {
    const t = setup();
    const p = t.payment();
    t.payments.seed(p);
    t.provider.charges.set(REF, t.paidCharge());

    const result = await t.run();

    expect(result).toEqual({ outcome: 'confirmed', orderId: t.order.id, paymentId: p.id });
    expect(t.payments.all()[0]).toMatchObject({ status: 'paid', paidAt: PAGO_EM });
    expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
  });

  it('sem paidAt do gateway: usa o relógio', async () => {
    const t = setup();
    t.payments.seed(t.payment());
    t.provider.charges.set(REF, t.paidCharge({ paidAt: null }));

    await t.run();

    expect(t.payments.confirmCalls[0].paidAt).toEqual(new Date(AGORA));
  });

  it('pagamento desconhecido e cobrança não paga: payment_not_found, nada gravado', async () => {
    const t = setup();
    t.provider.charges.set(REF, t.paidCharge({ status: 'pending', paidAt: null }));

    expect(await t.run()).toEqual({ outcome: 'payment_not_found' });
    expect(t.provider.getChargeCalls).toEqual([REF]);
    expect(t.payments.confirmCalls).toEqual([]);
  });

  it('pagamento desconhecido e gateway falhou: payment_not_found', async () => {
    const t = setup();
    t.provider.charges.set(REF, new PaymentProviderError('timeout'));

    expect(await t.run()).toEqual({ outcome: 'payment_not_found' });
  });

  it('pagamento desconhecido e erro que não é do gateway: relança', async () => {
    const t = setup();
    t.provider.charges.set(REF, new Error('MERCADOPAGO_ACCESS_TOKEN is not configured'));

    await expect(t.run()).rejects.toThrow('not configured');
  });

  it('pagamento desconhecido mas cobrança PAGA: orphan_paid, nada gravado', async () => {
    const t = setup();
    t.provider.charges.set(REF, t.paidCharge());

    expect(await t.run()).toEqual({ outcome: 'orphan_paid' });
    expect(t.payments.confirmCalls).toEqual([]);
    expect(t.payments.all()).toEqual([]);
  });

  it('fora de ordem: antes do checkout gravar → 503 (orphan_paid); depois → confirma', async () => {
    const t = setup();
    t.provider.charges.set(REF, t.paidCharge());

    expect((await t.run()).outcome).toBe('orphan_paid');

    t.payments.seed(t.payment());
    expect((await t.run()).outcome).toBe('confirmed');
  });

  it('gateway falhou: provider_unavailable com a causa, nada confirmado', async () => {
    const t = setup();
    t.payments.seed(t.payment());
    const cause = new PaymentProviderError('timeout');
    t.provider.charges.set(REF, cause);

    const result = await t.run();

    expect(result).toMatchObject({ outcome: 'provider_unavailable', cause });
    expect(t.payments.confirmCalls).toEqual([]);
  });

  it('erro que não é do gateway (ex.: configuração) é relançado', async () => {
    const t = setup();
    t.payments.seed(t.payment());
    t.provider.charges.set(REF, new Error('MERCADOPAGO_ACCESS_TOKEN is not configured'));

    await expect(t.run()).rejects.toThrow('not configured');
  });

  it.each(['pending', 'failed', 'refunded'] as const)(
    'API diz %s: not_paid, nada muda (nunca grava failed)',
    async (status) => {
      const t = setup();
      t.payments.seed(t.payment());
      t.provider.charges.set(REF, t.paidCharge({ status, paidAt: null }));

      const result = await t.run();

      expect(result).toMatchObject({ outcome: 'not_paid', chargeStatus: status });
      expect(t.payments.confirmCalls).toEqual([]);
      expect(t.payments.all()[0].status).toBe('pending');
      expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
    },
  );

  it.each([
    ['valor menor', { amountCents: 989 }],
    ['valor maior', { amountCents: 991 }],
    ['outra cobrança', { providerRef: 'ORDOUTRA' }],
  ])('pago mas divergente (%s): amount_mismatch, não libera', async (_, overrides) => {
    const t = setup();
    t.payments.seed(t.payment());
    t.provider.charges.set(REF, t.paidCharge(overrides));

    const result = await t.run();

    expect(result.outcome).toBe('amount_mismatch');
    expect(t.payments.confirmCalls).toEqual([]);
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
  });

  it('duplicado: o segundo é already_processed sem consultar o gateway de novo', async () => {
    const t = setup();
    t.payments.seed(t.payment());
    t.provider.charges.set(REF, t.paidCharge());

    expect((await t.run()).outcome).toBe('confirmed');
    expect((await t.run()).outcome).toBe('already_processed');
    expect(t.provider.getChargeCalls).toHaveLength(1);
    expect(t.payments.confirmCalls).toHaveLength(1);
  });

  it('duplicado simultâneo: só um confirma (o banco decide)', async () => {
    const t = setup();
    t.payments.seed(t.payment());
    t.provider.charges.set(REF, t.paidCharge());

    const results = await Promise.all([t.run(), t.run()]);

    expect(results.map((r) => r.outcome).sort()).toEqual(['already_processed', 'confirmed']);
  });

  it('duas cobranças pagas no mesmo pedido: a segunda é order_not_payable', async () => {
    const t = setup();
    const primeira = t.payment({ providerRef: 'ORDPRIMEIRA' });
    const segunda = t.payment({ providerRef: 'ORDSEGUNDA' });
    t.payments.seed(primeira);
    t.payments.seed(segunda);
    t.provider.charges.set('ORDPRIMEIRA', t.paidCharge({ providerRef: 'ORDPRIMEIRA' }));
    t.provider.charges.set('ORDSEGUNDA', t.paidCharge({ providerRef: 'ORDSEGUNDA' }));

    expect((await t.run('ORDPRIMEIRA')).outcome).toBe('confirmed');
    const result = await t.run('ORDSEGUNDA');

    expect(result).toEqual({
      outcome: 'order_not_payable',
      orderId: t.order.id,
      paymentId: segunda.id,
    });
    // O dinheiro entrou: o registro reflete isso (estorno manual a partir do log).
    expect(t.payments.all().map((p) => p.status)).toEqual(['paid', 'paid']);
  });

  it('pedido expired: order_not_payable', async () => {
    const t = setup('expired');
    t.payments.seed(t.payment());
    t.provider.charges.set(REF, t.paidCharge());

    expect((await t.run()).outcome).toBe('order_not_payable');
    expect((await t.orders.findById(t.order.id))?.status).toBe('expired');
  });

  it('pagamento refunded que a API diz pago: payment_not_pending, não libera', async () => {
    const t = setup();
    t.payments.seed(t.payment({ status: 'refunded' }));
    t.provider.charges.set(REF, t.paidCharge());

    expect((await t.run()).outcome).toBe('payment_not_pending');
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
  });

  it('preço do pedido diferente do valor do pagamento: price_mismatch, não libera', async () => {
    const t = setup();
    t.orders.seed({ ...t.order, priceCents: 1990 });
    t.payments.seed(t.payment());
    t.provider.charges.set(REF, t.paidCharge());

    expect((await t.run()).outcome).toBe('price_mismatch');
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
    // O dinheiro entrou: o pagamento reflete isso (estorno manual a partir do log).
    expect(t.payments.all()[0].status).toBe('paid');
  });

  it('pagamento sumiu entre a leitura e a confirmação: unknown_payment', async () => {
    const t = setup();
    const p = t.payment();
    t.payments.seed(p);
    t.provider.charges.set(REF, t.paidCharge());
    t.payments.confirmPayment = async () => 'unknown_payment';

    expect(await t.run()).toEqual({
      outcome: 'unknown_payment',
      orderId: t.order.id,
      paymentId: p.id,
    });
  });
});
