import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { MAX_WEBHOOK_BODY_BYTES } from '../../../src/api/webhooks';
import { newDraftOrder, type Order } from '../../../src/domain/orders';
import type { ChargeStatus, Payment } from '../../../src/domain/payments/payment';
import { PaymentProviderError } from '../../../src/domain/payments/provider';
import { templates } from '../../../src/templates';
import { recibo } from '../../../src/templates/recibo';
import { FakeCaptcha, MARCADORES_PESSOAIS, reciboFormData } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { InMemoryFileStorage } from '../helpers/in-memory-file-storage';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../helpers/in-memory-payment-repository';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';

const AGORA = '2026-12-04T15:00:00.000Z';
const REF = 'ORDTESTWEBHOOK1';
const URL = `/api/webhooks/pix?data.id=${REF}&type=order`;
/** Dados fictícios do pagador que um corpo de webhook poderia trazer: nunca vão para log. */
const PAGADOR = { name: 'Zzqpagador Ficticio Exemplo', cpf: '52998224725' };

function setup() {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository(orders);
  const provider = new FakePaymentProvider();
  provider.webhookResult = { ok: true, providerRef: REF };
  const clock = new FakeClock(AGORA);
  const files = new InMemoryFileStorage();
  const deps: Deps = {
    orders,
    payments,
    paymentProvider: provider,
    files,
    clock,
    captcha: new FakeCaptcha('ok'),
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: 'hash-ficticio',
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: new Date(AGORA),
    }),
    status: 'awaiting_payment',
  };
  orders.seed(order);
  const payment: Payment = {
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
  };
  const paidCharge: ChargeStatus = {
    providerRef: REF,
    status: 'paid',
    amountCents: 990,
    paidAt: new Date(AGORA),
  };
  const api = createApi(() => deps);

  const post = (
    url = URL,
    body: string = JSON.stringify({
      type: 'order',
      action: 'order.processed',
      data: { id: REF, payer: PAGADOR },
    }),
    headers: Record<string, string> = {},
  ) =>
    api.request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Signature': 'ts=1,v1=assinatura-ficticia',
        'X-Request-Id': 'req-ficticio',
        ...headers,
      },
      body,
    });

  return { api, deps, post, orders, payments, provider, files, order, payment, paidCharge };
}

let logSpies: MockInstance[];

beforeEach(() => {
  logSpies = [
    vi.spyOn(console, 'log').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  vi.restoreAllMocks();
});

function logLines(): Record<string, unknown>[] {
  return logSpies.flatMap((spy) => spy.mock.calls.map((args) => JSON.parse(String(args[0]))));
}

function allLogText(): string {
  return logSpies
    .flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')))
    .join('\n');
}

function expectNoPersonalData() {
  const text = allLogText();
  for (const marcador of [...MARCADORES_PESSOAIS, PAGADOR.name, PAGADOR.cpf, 'zzq.ficticio']) {
    expect(text).not.toContain(marcador);
  }
  // Nem cabeçalhos da requisição.
  expect(text).not.toContain('assinatura-ficticia');
  expect(text).not.toContain('req-ficticio');
}

describe('POST /api/webhooks/pix', () => {
  it('sucesso: 200 { ok: true }, pedido pago e entregue, log payment.confirmed com ids', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    const res = await t.post();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    // Sem ExecutionContext (api.request), a entrega roda antes da resposta.
    expect((await t.orders.findById(t.order.id))?.status).toBe('delivered');
    expect(logLines()).toContainEqual({
      level: 'info',
      event: 'payment.confirmed',
      order_id: t.order.id,
      payment_id: t.payment.id,
      provider_ref: REF,
    });
    expectNoPersonalData();
  });

  it('entrega ao verificador a URL completa, os cabeçalhos em minúsculas e o corpo cru', async () => {
    const t = setup();
    const body = '{"type":"order","data":{"id":"ORDTESTWEBHOOK1"}}';

    await t.post(URL, body);

    const [req] = t.provider.webhookRequests;
    expect(req.url).toBe(`http://localhost${URL}`);
    expect(req.headers['x-signature']).toBe('ts=1,v1=assinatura-ficticia');
    expect(req.headers['x-request-id']).toBe('req-ficticio');
    expect(Object.keys(req.headers).every((k) => k === k.toLowerCase())).toBe(true);
    expect(req.rawBody).toBe(body);
  });

  it('assinatura inválida: 401, nada processado, log warn sem conteúdo', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    t.provider.webhookResult = { ok: false, reason: 'bad_hmac' };

    const res = await t.post();

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'invalid_signature' });
    expect(t.provider.getChargeCalls).toEqual([]);
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
    expect(logLines()).toEqual([
      { level: 'warn', event: 'webhook.invalid_signature', error: 'bad_hmac' },
    ]);
    expectNoPersonalData();
  });

  it('o id processado é o assinado, nunca o do corpo', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    await t.post(URL, JSON.stringify({ type: 'order', data: { id: 'ORDDOCORPO' } }));

    expect(t.provider.getChargeCalls).toEqual([REF]);
  });

  it('pagamento ainda não gravado: 503 (o gateway reenvia) + log warn', async () => {
    const t = setup();

    const res = await t.post();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'payment_not_found' });
    expect(logLines()).toContainEqual({
      level: 'warn',
      event: 'webhook.payment_not_found',
      provider_ref: REF,
    });
  });

  it('gateway fora do ar: 503 + log error com o código', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, new PaymentProviderError('http_error', 500));

    const res = await t.post();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'provider_unavailable' });
    expect(logLines()).toContainEqual(
      expect.objectContaining({
        level: 'error',
        event: 'webhook.provider_failed',
        error: 'http_error',
        status: '500',
      }),
    );
  });

  it('não pago na API: 200, nada muda', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, { ...t.paidCharge, status: 'pending', paidAt: null });

    const res = await t.post();

    expect(res.status).toBe(200);
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
  });

  it('valor divergente: 200 + log error webhook.amount_mismatch, não libera', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, { ...t.paidCharge, amountCents: 1 });

    const res = await t.post();

    expect(res.status).toBe(200);
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
    expect(logLines()).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'webhook.amount_mismatch' }),
    );
  });

  it('duplicado: segundo aviso 200 e já processado', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    expect((await t.post()).status).toBe(200);
    expect((await t.post()).status).toBe(200);

    expect(t.payments.confirmCalls).toHaveLength(1);
    expect(logLines().map((l) => l.event)).toEqual([
      'payment.confirmed',
      'delivery.started',
      'order.delivered',
      'webhook.already_processed',
      // Sem RESEND_API_KEY (deps deste arquivo): o e-mail é pulado, com warn. As linhas vêm
      // agrupadas por espião (log, warn, error), por isso o warn aparece depois.
      'email.skipped',
    ]);
    // O aviso repetido não gera outro PDF.
    expect(t.files.keys()).toHaveLength(1);
  });

  it('pedido já pago por outra cobrança: 200 + log error payment.refund_required', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    t.orders.seed({ ...t.order, status: 'expired' });

    const res = await t.post();

    expect(res.status).toBe(200);
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'payment.refund_required',
      order_id: t.order.id,
      payment_id: t.payment.id,
      provider_ref: REF,
    });
  });

  it('pagamento refunded: 200 + log error webhook.payment_not_pending', async () => {
    const t = setup();
    t.payments.seed({ ...t.payment, status: 'refunded' });
    t.provider.charges.set(REF, t.paidCharge);

    const res = await t.post();

    expect(res.status).toBe(200);
    expect(logLines()).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'webhook.payment_not_pending' }),
    );
  });

  it('unknown_payment: 503 + log error', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    t.payments.confirmPayment = async () => 'unknown_payment';

    const res = await t.post();

    expect(res.status).toBe(503);
    expect(logLines()).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'webhook.unknown_payment' }),
    );
  });

  it.each([
    ['query type=orders', `/api/webhooks/pix?data.id=${REF}&type=orders`, '{}'],
    ['só no corpo (type)', `/api/webhooks/pix?data.id=${REF}`, '{"type":"order"}'],
    ['só no corpo (topic)', `/api/webhooks/pix?data.id=${REF}`, '{"topic":"orders"}'],
    ['query topic, corpo não JSON', `/api/webhooks/pix?data.id=${REF}&topic=order`, 'x'],
  ])('tópico de order aceito: %s', async (_, url, body) => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    expect((await t.post(url, body)).status).toBe(200);
    expect(t.provider.getChargeCalls).toEqual([REF]);
  });

  it.each([
    ['payment', `/api/webhooks/pix?data.id=${REF}&type=payment`, '{"type":"payment"}', 'payment'],
    ['sem tópico', `/api/webhooks/pix?data.id=${REF}`, '{"data":{}}', 'none'],
    ['divergente', `/api/webhooks/pix?data.id=${REF}&type=order`, '{"type":"payment"}', 'payment'],
    ['tópico não texto', `/api/webhooks/pix?data.id=${REF}`, '{"type":["order"]}', 'invalid'],
    [
      'tópico com caracteres estranhos',
      `/api/webhooks/pix?data.id=${REF}`,
      '{"type":"Zzqpagador 529.982.247-25"}',
      'invalid',
    ],
    [
      'tópico longo demais',
      `/api/webhooks/pix?data.id=${REF}`,
      `{"type":"${'a'.repeat(33)}"}`,
      'invalid',
    ],
    [
      'merchant_order',
      `/api/webhooks/pix?data.id=${REF}&topic=merchant_order`,
      '',
      'merchant_order',
    ],
  ])(
    'outro tópico (%s): 200 ignorado, sem consultar o gateway, log warn',
    async (_, url, body, topic) => {
      const t = setup();
      t.payments.seed(t.payment);

      const res = await t.post(url, body);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(t.provider.getChargeCalls).toEqual([]);
      expect(logLines()).toEqual([
        { level: 'warn', event: 'webhook.unknown_topic', provider_ref: REF, topic },
      ]);
      expectNoPersonalData();
    },
  );

  it.each(['bad_format', 'stale_ts', 'bad_hmac', 'secret_missing'] as const)(
    'assinatura recusada (%s): 401 com o motivo no log, sem valores',
    async (reason) => {
      const t = setup();
      t.provider.webhookResult = { ok: false, reason };

      const res = await t.post();

      expect(res.status).toBe(401);
      expect(logLines()).toEqual([
        { level: 'warn', event: 'webhook.invalid_signature', error: reason },
      ]);
      expectNoPersonalData();
    },
  );

  it('cobrança paga que não gravamos: 503 + log error payment.orphan_paid', async () => {
    const t = setup();
    t.provider.charges.set(REF, t.paidCharge);

    const res = await t.post();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'orphan_paid' });
    expect(logLines()).toEqual([
      { level: 'error', event: 'payment.orphan_paid', provider_ref: REF },
    ]);
  });

  it('cobrança não gravada e gateway fora: 503 + o warn de sempre', async () => {
    const t = setup();
    t.provider.charges.set(REF, new PaymentProviderError('timeout'));

    const res = await t.post();

    expect(res.status).toBe(503);
    expect(logLines()).toEqual([
      { level: 'warn', event: 'webhook.payment_not_found', provider_ref: REF },
    ]);
  });

  it('preço do pedido diferente do valor do pagamento: 200, não libera, log error', async () => {
    const t = setup();
    t.orders.seed({ ...t.order, priceCents: 1990 });
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    const res = await t.post();

    expect(res.status).toBe(200);
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'payment.price_mismatch',
      order_id: t.order.id,
      payment_id: t.payment.id,
      provider_ref: REF,
    });
  });

  it('corpo acima do limite: 413, sem verificar nem processar', async () => {
    const t = setup();

    const res = await t.post(URL, 'x'.repeat(MAX_WEBHOOK_BODY_BYTES + 1));

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(t.provider.webhookRequests).toEqual([]);
  });

  it('GET não existe: 404', async () => {
    const t = setup();
    const res = await t.api.request(URL);
    expect(res.status).toBe(404);
  });

  it('sem CORS: nenhuma origem liberada', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    const res = await t.post(URL, undefined, { origin: 'https://evil.example' });

    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('POST /api/webhooks/pix: entrega do PDF depois da confirmação', () => {
  /** ExecutionContext falso: guarda as tarefas do `waitUntil` para o teste esperar. */
  function fakeExecutionCtx() {
    const tasks: Promise<unknown>[] = [];
    return {
      tasks,
      ctx: {
        waitUntil: (task: Promise<unknown>) => void tasks.push(task),
        passThroughOnException: () => {},
        props: {},
      },
    };
  }

  function postWithCtx(
    t: ReturnType<typeof setup>,
    ctx: ReturnType<typeof fakeExecutionCtx>['ctx'],
  ) {
    return t.api.request(
      URL,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Signature': 'ts=1,v1=assinatura-ficticia',
        },
        body: JSON.stringify({ type: 'order', data: { id: REF } }),
      },
      undefined,
      ctx,
    );
  }

  it('com ExecutionContext: responde 200 antes de o PDF ficar pronto (waitUntil)', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.files.beforePut = () => gate;
    const exec = fakeExecutionCtx();

    const res = await postWithCtx(t, exec.ctx);

    expect(res.status).toBe(200);
    expect(exec.tasks).toHaveLength(1);
    // Respondeu com o pedido ainda `paid`: a entrega está parada no storage.
    expect((await t.orders.findById(t.order.id))?.status).toBe('paid');

    release();
    await Promise.all(exec.tasks);
    const entregue = await t.orders.findById(t.order.id);
    expect(entregue?.status).toBe('delivered');
    expect(t.files.keys()).toEqual([entregue?.pdfKey]);
  });

  it.each([
    [
      'o storage falha',
      (t: ReturnType<typeof setup>) => (t.files.failOnPut = new TypeError('R2 fora')),
      'storage',
      'TypeError',
    ],
    [
      'o template falha',
      (t: ReturnType<typeof setup>) =>
        (t.deps.templates = {
          latest: () => null,
          get: () => ({
            ...recibo,
            generate: async () => {
              const err = new Error('Zzqpagador não coube');
              err.name = 'PdfTooLongError';
              throw err;
            },
          }),
        }),
      'generate',
      'PdfTooLongError',
    ],
  ] as const)(
    '%s: 200 mesmo assim, pedido continua paid, log delivery.failed',
    async (_, quebrar, stage, nome) => {
      const t = setup();
      t.payments.seed(t.payment);
      t.provider.charges.set(REF, t.paidCharge);
      quebrar(t);

      const res = await t.post();

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
      expect(logLines()).toContainEqual({
        level: 'error',
        event: 'delivery.failed',
        order_id: t.order.id,
        stage,
        error: nome,
      });
      expect(t.files.keys()).toEqual([]);
      expectNoPersonalData();
    },
  );

  it('erro inesperado na entrega (banco lança): 200, log delivery.failed, nada sobe', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    vi.spyOn(t.orders, 'findById').mockRejectedValue(new RangeError('D1 caiu'));
    const exec = fakeExecutionCtx();

    const res = await postWithCtx(t, exec.ctx);
    await Promise.all(exec.tasks);

    expect(res.status).toBe(200);
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'delivery.failed',
      order_id: t.order.id,
      error: 'RangeError',
    });
  });

  it('só o resultado confirmed dispara a entrega (aviso repetido, não pago: nada)', async () => {
    const t = setup();
    t.payments.seed({ ...t.payment, status: 'paid' });
    t.orders.seed({ ...t.order, status: 'paid' });

    await t.post();

    expect(t.files.putCalls).toEqual([]);
    expect((await t.orders.findById(t.order.id))?.status).toBe('paid');

    const t2 = setup();
    t2.payments.seed(t2.payment);
    t2.provider.charges.set(REF, { ...t2.paidCharge, status: 'pending' });
    await t2.post();
    expect(t2.files.putCalls).toEqual([]);
  });
});

describe('POST /api/webhooks/pix: logs da entrega', () => {
  it('entrega com sucesso loga só ids: sem formulário, nomes, CPF, e-mail, hash do token nem chave do PDF', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    await t.post();

    const entregue = await t.orders.findById(t.order.id);
    expect(entregue?.status).toBe('delivered');
    expect(logLines()).toContainEqual({
      level: 'info',
      event: 'order.delivered',
      order_id: t.order.id,
      template_id: 'recibo',
      template_version: 1,
    });
    expectNoPersonalData();
    const text = allLogText();
    expect(text).not.toContain(t.order.tokenHash);
    expect(text).not.toContain(entregue?.pdfKey ?? 'pdf/');
    expect(text).not.toContain('formData');
    expect(text).not.toContain('form_data');
  });

  it('webhook repetido depois de uma entrega que falhou: 200, não gera PDF (a nova tentativa é no download)', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    t.files.failOnPut = new TypeError('R2 fora');
    await t.post();
    t.files.failOnPut = null;

    const repetido = await t.post();

    expect(repetido.status).toBe(200);
    expect(t.files.keys()).toEqual([]);
    expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
  });

  it('cinco avisos repetidos depois da entrega: um PDF só, nenhum put a mais', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);

    for (let i = 0; i < 5; i++) expect((await t.post()).status).toBe(200);

    expect(t.files.putCalls).toHaveLength(1);
    expect(t.files.keys()).toEqual([(await t.orders.findById(t.order.id))?.pdfKey]);
  });
});

describe('POST /api/webhooks/pix: logs da entrega', () => {
  it('delivery.started (só order_id) sai antes da geração, para denunciar morte por CPU', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    // Se o Worker morresse durante o put, o único rastro seria o delivery.started.
    let eventosNoPut: unknown[] = [];
    t.files.beforePut = async () => {
      eventosNoPut = logLines().map((l) => l.event);
    };

    await t.post();

    expect(eventosNoPut).toContain('delivery.started');
    expect(logLines()).toContainEqual({
      level: 'info',
      event: 'delivery.started',
      order_id: t.order.id,
    });
  });

  it('banco falha no markDelivered e o PDF não sai do R2: 200, delivery.failed + orphan_pdf', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    vi.spyOn(t.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1'));
    t.files.failOnDelete = new Error('R2 fora');

    const res = await t.post();

    expect(res.status).toBe(200);
    expect(logLines()).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'delivery.failed', stage: 'database' }),
    );
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'delivery.orphan_pdf',
      order_id: t.order.id,
    });
    expect(allLogText()).not.toContain('pdf/');
  });

  it('pedido apagado no meio e o PDF não sai do R2: 200, delivery.skipped + orphan_pdf', async () => {
    const t = setup();
    t.payments.seed(t.payment);
    t.provider.charges.set(REF, t.paidCharge);
    t.files.beforePut = async () => {
      await t.orders.erasePersonalData({ id: t.order.id, status: 'paid', pdfKey: null });
    };
    t.files.failOnDelete = new Error('R2 fora');

    const res = await t.post();

    expect(res.status).toBe(200);
    expect(logLines()).toContainEqual({
      level: 'warn',
      event: 'delivery.skipped',
      order_id: t.order.id,
      error: 'order_changed',
    });
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'delivery.orphan_pdf',
      order_id: t.order.id,
    });
  });
});
