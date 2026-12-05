import { createHmac } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { createApi } from '../../src/api/app';
import { buildDeps } from '../../src/api/deps';
import { orders, payments } from '../../src/db/schema';
import { purgeExpiredOrders } from '../../src/domain/use-cases/purge-expired-orders';
import { createDb, type Db } from '../../src/infra/d1/db';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { D1PaymentRepository } from '../../src/infra/d1/payment-repository';
import { MercadoPagoProvider } from '../../src/infra/payments/mercadopago';
import { buildManifest } from '../../src/infra/payments/mercadopago-webhook';
import { R2FileStorage } from '../../src/infra/r2-file-storage';
import { createTestPlatform } from './helpers/d1';
import { AGORA, pagamentoFicticio, pedidoFicticio } from './helpers/fixtures';

// Segredo, token e ids fictícios.
const SECRET = 'segredo-ficticio-do-webhook';
const REF = 'ORD01JFICTICIOWEBHOOK00001';
const TS = String(Math.floor(AGORA.getTime() / 1000));

/** Resposta do `GET /v1/orders/{id}` com a order paga (valor do pagamento fictício: 14,90). */
function orderPaga(amount = '14.90', id = REF) {
  return {
    id,
    status: 'processed',
    total_amount: amount,
    transactions: {
      payments: [
        {
          id: 'PAY01JFICTICIO',
          amount,
          status: 'processed',
          date_approved: '2026-12-02T12:03:00.000Z',
          // Dados do pagador que a API devolve: nunca gravados nem logados.
          payer: { first_name: 'Zzqpagador', identification: { number: '52998224725' } },
        },
      ],
    },
  };
}

/**
 * Webhook de ponta a ponta com o composition root real: rota Hono → assinatura HMAC de
 * verdade (MercadoPagoProvider) → caso de uso → D1PaymentRepository no D1 do workerd.
 * Falsos: só o `fetch` do gateway e o relógio.
 */
describe('Webhook Pix com D1 real', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let fetchCalls: number;
  let gatewayBody: unknown;
  /** Quando definido, responde por id (várias cobranças); senão, `gatewayBody`. */
  let gatewayPorId: ((id: string) => unknown) | null;
  let gatewayForaDoAr: boolean;
  let fetchUrls: string[];
  let api: ReturnType<typeof createApi>;
  let logs: MockInstance[];

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    api = createApi((env) => ({
      ...buildDeps(env),
      paymentProvider: new MercadoPagoProvider({
        environment: 'development',
        accessToken: 'TEST-ficticio',
        webhookSecret: SECRET,
        now: () => AGORA,
        fetch: async (input) => {
          fetchCalls++;
          const url = String(input);
          fetchUrls.push(url);
          if (gatewayForaDoAr) throw new TypeError('fetch failed');
          const id = url.split('/').pop() ?? '';
          const body = gatewayPorId ? gatewayPorId(id) : gatewayBody;
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      }),
    }));
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
    fetchCalls = 0;
    gatewayBody = orderPaga();
    gatewayPorId = null;
    gatewayForaDoAr = false;
    fetchUrls = [];
    logs = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    return () => vi.restoreAllMocks();
  });

  async function pedidoAguardando() {
    const pedido = await pedidoFicticio({ status: 'awaiting_payment' });
    await new D1OrderRepository(db).create(pedido);
    const pagamento = pagamentoFicticio(pedido.id, { providerRef: REF });
    await new D1PaymentRepository(db).create(pagamento);
    return { pedido, pagamento };
  }

  function webhook(v1?: string, ref = REF, body?: string) {
    const signature =
      v1 ??
      createHmac('sha256', SECRET)
        .update(buildManifest(ref, 'req-1', TS))
        .digest('hex');
    return api.request(
      `/api/webhooks/pix?data.id=${ref}&type=order`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-signature': `ts=${TS},v1=${signature}`,
          'x-request-id': 'req-1',
        },
        body:
          body ?? JSON.stringify({ type: 'order', action: 'order.processed', data: { id: ref } }),
      },
      platform.env,
    );
  }

  /**
   * Eventos da confirmação do pagamento. Os da entrega do PDF (que roda depois da
   * confirmação e aqui falha, porque o pedido fictício não é um recibo válido) ficam de
   * fora: a entrega tem os testes dela em delivery-api.test.ts.
   */
  function events(): string[] {
    return (
      logs
        .flatMap((spy) => spy.mock.calls.map((args) => String(JSON.parse(String(args[0])).event)))
        // Entrega e e-mail têm os próprios testes (delivery-api, order-link-email).
        .filter(
          (e) => !e.startsWith('delivery.') && !e.startsWith('email.') && e !== 'order.delivered',
        )
    );
  }

  it('assinatura válida + API paga: pedido e pagamento pagos', async () => {
    const { pedido } = await pedidoAguardando();

    const res = await webhook();

    expect(res.status).toBe(200);
    const [order] = await db.select().from(orders);
    const [payment] = await db.select().from(payments);
    expect(order.id).toBe(pedido.id);
    expect(order.status).toBe('paid');
    expect(payment.status).toBe('paid');
    expect(events()).toEqual(['payment.confirmed']);
    // Nada do pagador no banco nem no log.
    const dump = JSON.stringify({ order, payment, logs: logs.map((s) => s.mock.calls) });
    expect(dump).not.toContain('Zzqpagador');
    expect(dump).not.toContain('52998224725');
  });

  it('assinatura inválida: 401 e nada muda (nem consulta o gateway)', async () => {
    await pedidoAguardando();

    const res = await webhook('0'.repeat(64));

    expect(res.status).toBe(401);
    expect(fetchCalls).toBe(0);
    const [order] = await db.select().from(orders);
    expect(order.status).toBe('awaiting_payment');
  });

  it('valor divergente na API: 200, nada liberado', async () => {
    await pedidoAguardando();
    gatewayBody = orderPaga('1.00');

    expect((await webhook()).status).toBe(200);

    const [order] = await db.select().from(orders);
    const [payment] = await db.select().from(payments);
    expect(order.status).toBe('awaiting_payment');
    expect(payment.status).toBe('pending');
    expect(events()).toEqual(['webhook.amount_mismatch']);
  });

  it('duplicado em sequência: confirma uma vez só', async () => {
    await pedidoAguardando();

    expect((await webhook()).status).toBe(200);
    expect((await webhook()).status).toBe(200);

    expect(events()).toEqual(['payment.confirmed', 'webhook.already_processed']);
    expect(fetchCalls).toBe(1);
  });

  it('duplicado simultâneo (5 avisos ao mesmo tempo): confirma uma vez só', async () => {
    await pedidoAguardando();

    const respostas = await Promise.all(Array.from({ length: 5 }, () => webhook()));

    expect(respostas.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const confirmados = events().filter((e) => e === 'payment.confirmed');
    expect(confirmados).toHaveLength(1);
    expect(events().filter((e) => e === 'webhook.already_processed')).toHaveLength(4);
    const [order] = await db.select().from(orders);
    expect(order.status).toBe('paid');
  });

  it('fora de ordem: antes do checkout gravar → 503 (cobrança paga: alerta orphan_paid); depois → confirma', async () => {
    expect((await webhook()).status).toBe(503);

    await pedidoAguardando();
    expect((await webhook()).status).toBe(200);

    // Ordem não garantida entre console.warn e console.log: compara ordenado.
    expect(events().sort()).toEqual(['payment.confirmed', 'payment.orphan_paid']);
  });

  function logText(): string {
    return logs
      .flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')))
      .join('\n');
  }

  it('API do gateway fora do ar: 503 sem mudar nada no banco; quando volta, confirma', async () => {
    await pedidoAguardando();
    gatewayForaDoAr = true;

    const res = await webhook();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'provider_unavailable' });
    const [order] = await db.select().from(orders);
    const [payment] = await db.select().from(payments);
    expect(order.status).toBe('awaiting_payment');
    expect(payment.status).toBe('pending');
    expect(payment.paidAt).toBeNull();

    gatewayForaDoAr = false;
    expect((await webhook()).status).toBe(200);
    const [depois] = await db.select().from(orders);
    expect(depois.status).toBe('paid');
  });

  it('mesmo aviso 20 vezes ao mesmo tempo: uma confirmação, nenhum erro', async () => {
    await pedidoAguardando();

    const respostas = await Promise.all(Array.from({ length: 20 }, () => webhook()));

    expect(new Set(respostas.map((r) => r.status))).toEqual(new Set([200]));
    expect(events().filter((e) => e === 'payment.confirmed')).toHaveLength(1);
    expect(events().filter((e) => e === 'webhook.already_processed')).toHaveLength(19);
    expect(events()).not.toContain('api.unhandled_error');
    const [payment] = await db.select().from(payments);
    expect(payment.status).toBe('paid');
  });

  it('id do corpo diferente da query: o gateway é consultado só com o data.id assinado', async () => {
    await pedidoAguardando();

    const res = await webhook(
      undefined,
      REF,
      JSON.stringify({ type: 'order', data: { id: 'ORD01JFICTICIODOCORPO0009' } }),
    );

    expect(res.status).toBe(200);
    expect(fetchUrls).toEqual([`https://api.mercadopago.com/v1/orders/${REF}`]);
  });

  describe('duas cobranças pagas do mesmo pedido', () => {
    const REF_2 = 'ORD01JFICTICIOWEBHOOK00002';

    async function pedidoComDuasCobrancas() {
      const { pedido, pagamento } = await pedidoAguardando();
      const segundo = pagamentoFicticio(pedido.id, { providerRef: REF_2 });
      await new D1PaymentRepository(db).create(segundo);
      gatewayPorId = (id) => orderPaga('14.90', id);
      return { pedido, primeiro: pagamento, segundo };
    }

    it('em sequência: a primeira confirma, a segunda vira order_not_payable com log de estorno', async () => {
      const { pedido, segundo } = await pedidoComDuasCobrancas();

      expect((await webhook(undefined, REF)).status).toBe(200);
      expect((await webhook(undefined, REF_2)).status).toBe(200);

      const [order] = await db.select().from(orders);
      expect(order.status).toBe('paid');
      // O dinheiro das duas entrou: os dois registros refletem isso.
      const status = (await db.select().from(payments)).map((p) => p.status);
      expect(status).toEqual(['paid', 'paid']);
      const estorno = logs
        .flatMap((spy) => spy.mock.calls.map((args) => JSON.parse(String(args[0]))))
        .filter((l) => l.event === 'payment.refund_required');
      expect(estorno).toEqual([
        {
          level: 'error',
          event: 'payment.refund_required',
          order_id: pedido.id,
          payment_id: segundo.id,
          provider_ref: REF_2,
        },
      ]);
    });

    it('ao mesmo tempo: exatamente uma confirma e exatamente uma pede estorno', async () => {
      await pedidoComDuasCobrancas();

      const respostas = await Promise.all([webhook(undefined, REF), webhook(undefined, REF_2)]);

      expect(respostas.map((r) => r.status)).toEqual([200, 200]);
      expect(events().filter((e) => e === 'payment.confirmed')).toHaveLength(1);
      expect(events().filter((e) => e === 'payment.refund_required')).toHaveLength(1);
      const [order] = await db.select().from(orders);
      expect(order.status).toBe('paid');
    });
  });

  it('pedido expirado pela limpeza real (48 h) e pago depois: 200, continua expired e sem dados, log de estorno', async () => {
    const { pedido } = await pedidoAguardando();
    const limpeza = await purgeExpiredOrders(
      {
        orders: new D1OrderRepository(db),
        files: new R2FileStorage(platform.files),
        clock: { now: () => new Date(AGORA.getTime() + 49 * 60 * 60 * 1000) },
      },
      { batchSize: 10, maxBatches: 1 },
    );
    expect(limpeza.erased).toBe(1);

    const res = await webhook();

    expect(res.status).toBe(200);
    const [order] = await db.select().from(orders);
    expect(order.id).toBe(pedido.id);
    expect(order.status).toBe('expired');
    expect(order.formData).toBeNull();
    expect(order.email).toBeNull();
    expect(events()).toContain('payment.refund_required');
    expect(events()).not.toContain('payment.confirmed');
  });

  it('pagamento refunded no banco e API diz paga: 200, não libera nem mexe no pagamento', async () => {
    const pedido = await pedidoFicticio({ status: 'awaiting_payment' });
    await new D1OrderRepository(db).create(pedido);
    await new D1PaymentRepository(db).create(
      pagamentoFicticio(pedido.id, { providerRef: REF, status: 'refunded' }),
    );

    expect((await webhook()).status).toBe(200);

    const [order] = await db.select().from(orders);
    const [payment] = await db.select().from(payments);
    expect(order.status).toBe('awaiting_payment');
    expect(payment.status).toBe('refunded');
    expect(events()).toEqual(['webhook.payment_not_pending']);
  });

  it('nenhum caminho loga segredo, assinatura, request-id, e-mail ou dados do pedido', async () => {
    await pedidoAguardando();
    await webhook('0'.repeat(64));
    await webhook();
    await webhook();

    const texto = logText();
    for (const proibido of [
      SECRET,
      'TEST-ficticio',
      'req-1',
      '0'.repeat(64),
      'joana.exemplo@example.com',
      'Joana Exemplo',
      '529.982.247-25',
      'Zzqpagador',
      '52998224725',
    ]) {
      expect(texto, proibido).not.toContain(proibido);
    }
  });
});
