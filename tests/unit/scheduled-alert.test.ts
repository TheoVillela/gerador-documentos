import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { buildAlertTarget } from '../../src/api/deps';
import { newDraftOrder } from '../../src/domain/orders';
import type { EmailMessage, Mailer } from '../../src/domain/ports';
import {
  dispatchScheduled,
  PURGE_CRON,
  runStuckDeliveryAlert,
  STUCK_ALERT_CRON,
} from '../../src/scheduled';
import { reciboFormData } from '../helpers/order-fixtures';
import { readWranglerConfig } from '../helpers/wrangler-config';
import { FakeClock } from './helpers/fake-clock';
import { InMemoryOrderRepository } from './helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from './helpers/in-memory-payment-repository';

const AGORA = new Date('2026-12-07T15:00:00.000Z');
const EMAIL_CLIENTE = 'zzq.cliente@example.com';

const lines = (spy: MockInstance) =>
  spy.mock.calls.map(([l]) => JSON.parse(String(l)) as Record<string, unknown>);

class FakeMailer implements Mailer {
  readonly sent: EmailMessage[] = [];
  constructor(private readonly fail = false) {}
  async send(message: EmailMessage): Promise<void> {
    if (this.fail) {
      const err = new Error(`recusado para ${EMAIL_CLIENTE}`);
      err.name = 'EmailSendError';
      throw err;
    }
    this.sent.push(message);
  }
}

/** Um pedido `paid` com pagamento confirmado há `min` minutos. */
function comPedidoPago(min: number) {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository(orders);
  const order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: crypto.randomUUID().replaceAll('-', '').padEnd(64, '0'),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: EMAIL_CLIENTE,
      priceCents: 990,
      now: AGORA,
    }),
    status: 'paid' as const,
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
    createdAt: AGORA,
    paidAt: new Date(AGORA.getTime() - min * 60_000),
    pixCopyPaste: null,
    pixQrPngBase64: null,
    pixExpiresAt: null,
  });
  return { orders, payments, order, clock: new FakeClock(AGORA) };
}

describe('cron do alerta de entrega parada', () => {
  let log: MockInstance;
  let warn: MockInstance;
  let error: MockInstance;

  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('o wrangler.jsonc tem exatamente os dois gatilhos que o código conhece, nos dois ambientes', () => {
    for (const env of [undefined, 'staging']) {
      expect([...(readWranglerConfig(env).triggers.crons ?? [])].sort()).toEqual(
        [PURGE_CRON, STUCK_ALERT_CRON].sort(),
      );
    }
  });

  it('gatilho do alerta roda só o alerta', async () => {
    const t = comPedidoPago(10);
    const purge = vi.fn();
    const waitUntil = vi.fn();

    dispatchScheduled(
      STUCK_ALERT_CRON,
      {} as Env,
      { waitUntil },
      {
        purge,
        alert: () => ({ payments: t.payments, clock: t.clock, alert: null }),
      },
    );
    await waitUntil.mock.calls[0]?.[0];

    expect(purge).not.toHaveBeenCalled();
    expect(lines(error)).toContainEqual(
      expect.objectContaining({ event: 'delivery.stuck', order_id: t.order.id }),
    );
  });

  it.each([PURGE_CRON, '15 3 * * *', ''])(
    'qualquer outro gatilho (%j) roda a limpeza: a LGPD nunca para por um cron renomeado',
    (cron) => {
      const alert = vi.fn();
      const purge = vi.fn(() => ({
        orders: new InMemoryOrderRepository(),
        files: { put: async () => {}, get: async () => null, delete: async () => {} },
        clock: new FakeClock(AGORA),
      }));

      dispatchScheduled(cron, {} as Env, { waitUntil: vi.fn() }, { purge, alert });

      expect(purge).toHaveBeenCalledOnce();
      expect(alert).not.toHaveBeenCalled();
    },
  );

  it('parado: log error delivery.stuck com id e minutos; e-mail enviado', async () => {
    const t = comPedidoPago(12);
    const mailer = new FakeMailer();

    await runStuckDeliveryAlert({
      payments: t.payments,
      clock: t.clock,
      alert: { mailer, to: 'zzq.dono@example.com' },
    });

    expect(lines(error)).toEqual([
      { level: 'error', event: 'delivery.stuck', order_id: t.order.id, stuck_minutes: 12 },
    ]);
    expect(mailer.sent).toHaveLength(1);
  });

  it('sem destino: o alerta fica no log e avisa que o e-mail não está configurado', async () => {
    const t = comPedidoPago(12);

    await runStuckDeliveryAlert({ payments: t.payments, clock: t.clock, alert: null });

    expect(lines(warn)).toEqual([
      { level: 'warn', event: 'alert.email_skipped', error: 'alert_email_not_configured' },
    ]);
  });

  it('nada parado: nenhum log (o cron de 5 min não enche o painel)', async () => {
    const t = comPedidoPago(2);

    await runStuckDeliveryAlert({ payments: t.payments, clock: t.clock, alert: null });

    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('falha no envio: log alert.email_failed só com o nome do erro (a mensagem pode ter dado)', async () => {
    const t = comPedidoPago(12);

    await runStuckDeliveryAlert({
      payments: t.payments,
      clock: t.clock,
      alert: { mailer: new FakeMailer(true), to: 'zzq.dono@example.com' },
    });

    expect(lines(error)).toContainEqual({
      level: 'error',
      event: 'alert.email_failed',
      order_id: t.order.id,
      error: 'EmailSendError',
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain(EMAIL_CLIENTE);
  });

  it('banco fora do ar: log cron.stuck_alert_crashed e a promessa rejeita (falha no painel)', async () => {
    const t = comPedidoPago(12);
    vi.spyOn(t.payments, 'listStuckDeliveries').mockRejectedValue(new Error('D1 down'));

    await expect(
      runStuckDeliveryAlert({ payments: t.payments, clock: t.clock, alert: null }),
    ).rejects.toThrow('D1 down');
    expect(lines(error)).toEqual([
      { level: 'error', event: 'cron.stuck_alert_crashed', error: 'Error' },
    ]);
  });
});

describe('buildAlertTarget', () => {
  const base = { RESEND_API_KEY: 're_zzqficticio', EMAIL_FROM: 'DocGen <onboarding@resend.dev>' };

  it('com chave, remetente e destinatário válido: destino montado', () => {
    expect(buildAlertTarget({ ...base, ALERT_EMAIL_TO: ' zzq.dono@example.com ' })?.to).toBe(
      'zzq.dono@example.com',
    );
  });

  it.each([
    undefined,
    '',
    'sem-arroba',
    'a@b',
    'a@b.com, c@d.com',
    'Dono <a@b.com>',
    'a b@c.com',
    `${'a'.repeat(250)}@b.com`,
  ])('destinatário inválido (%j): sem e-mail (só log)', (to) => {
    expect(buildAlertTarget({ ...base, ALERT_EMAIL_TO: to })).toBeNull();
  });

  it('sem chave do Resend ou sem remetente: sem e-mail', () => {
    const to = 'zzq.dono@example.com';
    expect(buildAlertTarget({ EMAIL_FROM: base.EMAIL_FROM, ALERT_EMAIL_TO: to })).toBeNull();
    expect(
      buildAlertTarget({ RESEND_API_KEY: base.RESEND_API_KEY, ALERT_EMAIL_TO: to }),
    ).toBeNull();
  });
});
