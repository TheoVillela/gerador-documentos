import { describe, expect, it } from 'vitest';
import { newDraftOrder, type OrderStatus } from '../../../../src/domain/orders';
import type { EmailMessage, Mailer } from '../../../../src/domain/ports';
import {
  alertStuckDeliveries,
  buildStuckDeliveryMessage,
  MAX_ALERT_EMAILS_PER_RUN,
  STUCK_DELIVERY_MINUTES,
  STUCK_DELIVERY_QUERY_LIMIT,
  type StuckDelivery,
} from '../../../../src/domain/use-cases/alert-stuck-deliveries';
import { MARCADORES_PESSOAIS, reciboFormData } from '../../../helpers/order-fixtures';
import { FakeClock } from '../../helpers/fake-clock';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../../helpers/in-memory-payment-repository';

const AGORA = new Date('2026-12-07T15:00:00.000Z');
const EMAIL_CLIENTE = 'zzq.cliente@example.com';
const DONO = 'zzq.dono@example.com';
const minutosAtras = (min: number) => new Date(AGORA.getTime() - min * 60_000);

class FakeMailer implements Mailer {
  readonly sent: EmailMessage[] = [];
  constructor(private readonly fail = false) {}
  async send(message: EmailMessage): Promise<void> {
    if (this.fail) throw new Error('resend down');
    this.sent.push(message);
  }
}

function setup() {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository(orders);
  const clock = new FakeClock(AGORA);

  /** Pedido no status pedido, com um pagamento `paid` confirmado há `min` minutos. */
  function pagoHa(min: number, status: OrderStatus = 'paid') {
    const order = {
      ...newDraftOrder({
        id: crypto.randomUUID(),
        tokenHash: crypto.randomUUID().replaceAll('-', '').padEnd(64, '0'),
        templateId: 'recibo',
        templateVersion: 1,
        formData: reciboFormData(),
        email: EMAIL_CLIENTE,
        priceCents: 990,
        now: minutosAtras(min + 1),
      }),
      status,
    };
    orders.seed(order);
    payments.seed({
      id: crypto.randomUUID(),
      orderId: order.id,
      provider: 'mercadopago',
      providerRef: `ORD-${crypto.randomUUID()}`,
      method: 'pix',
      amountCents: 990,
      status: 'paid',
      createdAt: minutosAtras(min + 1),
      paidAt: minutosAtras(min),
      pixCopyPaste: null,
      pixQrPngBase64: null,
      pixExpiresAt: null,
    });
    return order;
  }

  return { orders, payments, clock, pagoHa };
}

describe('alertStuckDeliveries', () => {
  it(`pago há ${STUCK_DELIVERY_MINUTES} min ou mais e ainda paid: parado; antes disso, não`, async () => {
    const t = setup();
    const parado = t.pagoHa(STUCK_DELIVERY_MINUTES);
    t.pagoHa(STUCK_DELIVERY_MINUTES - 1);

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: null,
    });

    expect(result.stuck).toEqual([
      { orderId: parado.id, paidAt: minutosAtras(STUCK_DELIVERY_MINUTES), stuckMinutes: 5 },
    ]);
  });

  it('entregue ou expirado não conta, por mais antigo que seja', async () => {
    const t = setup();
    t.pagoHa(60, 'delivered');
    t.pagoHa(60, 'expired');

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: null,
    });

    expect(result.stuck).toEqual([]);
  });

  it('o relógio anda: o mesmo pedido passa a contar depois de 5 min', async () => {
    const t = setup();
    t.pagoHa(2);
    const deps = { payments: t.payments, clock: t.clock, alert: null };

    expect((await alertStuckDeliveries(deps)).stuck).toHaveLength(0);
    t.clock.advance(3 * 60_000);
    expect((await alertStuckDeliveries(deps)).stuck).toHaveLength(1);
  });

  it('um e-mail por pedido parado, com chave de idempotência por pedido', async () => {
    const t = setup();
    const a = t.pagoHa(30);
    const b = t.pagoHa(10);
    const mailer = new FakeMailer();

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: { mailer, to: DONO },
    });

    expect(result.emailed).toBe(2);
    expect(mailer.sent.map((m) => [m.to, m.idempotencyKey])).toEqual([
      [DONO, `stuck-delivery/${a.id}`],
      [DONO, `stuck-delivery/${b.id}`],
    ]);
  });

  it(`no máximo ${MAX_ALERT_EMAILS_PER_RUN} e-mails por execução; todos os parados no resultado`, async () => {
    const t = setup();
    for (let i = 0; i < MAX_ALERT_EMAILS_PER_RUN + 3; i++) t.pagoHa(10 + i);
    const mailer = new FakeMailer();

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: { mailer, to: DONO },
    });

    expect(mailer.sent).toHaveLength(MAX_ALERT_EMAILS_PER_RUN);
    expect(result.stuck).toHaveLength(MAX_ALERT_EMAILS_PER_RUN + 3);
    expect(result.truncated).toBe(false);
  });

  it('falha no envio não interrompe: volta em emailFailures', async () => {
    const t = setup();
    const parado = t.pagoHa(10);

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: { mailer: new FakeMailer(true), to: DONO },
    });

    expect(result.emailed).toBe(0);
    expect(result.emailFailures.map((f) => f.orderId)).toEqual([parado.id]);
    expect(result.stuck).toHaveLength(1);
  });

  it('sem destino configurado: lista os parados e não envia nada', async () => {
    const t = setup();
    t.pagoHa(10);

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: null,
    });

    expect(result).toMatchObject({ emailed: 0, emailFailures: [] });
    expect(result.stuck).toHaveLength(1);
  });

  it('pedido com dois pagamentos pagos aparece uma vez, pelo pagamento mais antigo', async () => {
    const t = setup();
    const order = t.pagoHa(20);
    t.payments.seed({
      ...t.payments.all()[0],
      id: crypto.randomUUID(),
      providerRef: `ORD-${crypto.randomUUID()}`,
      paidAt: minutosAtras(8),
    });

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: null,
    });

    expect(result.stuck).toEqual([
      { orderId: order.id, paidAt: minutosAtras(20), stuckMinutes: 20 },
    ]);
  });

  it('consulta cheia vira truncated', async () => {
    const t = setup();
    for (let i = 0; i < STUCK_DELIVERY_QUERY_LIMIT; i++) t.pagoHa(10);

    const result = await alertStuckDeliveries({
      payments: t.payments,
      clock: t.clock,
      alert: null,
    });

    expect(result.truncated).toBe(true);
  });
});

describe('buildStuckDeliveryMessage', () => {
  const item = {
    orderId: '0b6f2c1e-0000-4000-8000-000000000001',
    paidAt: minutosAtras(12),
    stuckMinutes: 12,
  };

  it('assunto, id, minutos e o que fazer; nada do documento nem do cliente', () => {
    const message = buildStuckDeliveryMessage(DONO, item);

    expect(message.subject).toBe(`[DocGen] Pedido pago sem PDF: ${item.orderId}`);
    expect(message.text).toContain(item.orderId);
    expect(message.text).toContain('delivery.failed');
    for (const parte of [message.subject, message.text, message.html]) {
      expect(parte).not.toContain(EMAIL_CLIENTE);
      for (const marcador of MARCADORES_PESSOAIS) expect(parte).not.toContain(marcador);
    }
  });

  it('mesmo pedido em outra execução: conteúdo idêntico (o Resend recusa a mesma chave com outro conteúdo)', () => {
    const primeira = buildStuckDeliveryMessage(DONO, item);
    const maisTarde: StuckDelivery = { ...item, stuckMinutes: 17 };
    const cincoMinDepois = buildStuckDeliveryMessage(DONO, maisTarde);

    expect(cincoMinDepois).toEqual(primeira);
  });

  it('o HTML escapa o que interpola', () => {
    const message = buildStuckDeliveryMessage(DONO, { ...item, orderId: '<b>x</b>' });

    expect(message.html).not.toContain('<b>x</b>');
    expect(message.html).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});
