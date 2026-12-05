import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { MAX_WEBHOOK_BODY_BYTES } from '../../../src/api/webhooks';
import { newDraftOrder, type Order, type OrderStatus } from '../../../src/domain/orders';
import type { Payment, PaymentStatus } from '../../../src/domain/payments/payment';
import type { FileStorage } from '../../../src/domain/ports';
import { MercadoPagoProvider } from '../../../src/infra/payments/mercadopago';
import {
  buildManifest,
  SIGNATURE_TOLERANCE_MS,
} from '../../../src/infra/payments/mercadopago-webhook';
import { templates } from '../../../src/templates';
import { FakeCaptcha, MARCADORES_PESSOAIS, reciboFormData } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../helpers/in-memory-payment-repository';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';

/**
 * Webhook Pix tentando quebrar o fluxo, com a assinatura HMAC DE VERDADE
 * (`MercadoPagoProvider` + `crypto.subtle`) e o adaptador de verdade lendo a resposta do
 * `GET /v1/orders/{id}`. Falsos: só o `fetch` do gateway, o relógio e os repositórios em
 * memória. Segredo, ids, token e pagador: todos fictícios.
 */

const SECRET = 'segredo-ficticio-do-webhook-zzq';
const ACCESS_TOKEN = 'TEST-0000000000000000-000000-zzqtokenficticio';
const REF = 'ORD01JFICTICIOATAQUE00001';
const OUTRO_REF = 'ORD01JFICTICIOOUTRA000002';
const REQUEST_ID = 'b1c2d3e4-0000-4000-8000-zzqrequestid';
const AGORA = new Date('2026-12-04T15:00:00.000Z');
const TS = String(Math.floor(AGORA.getTime() / 1000));
const PRECO = 990;
/** Pagador que a API do gateway devolve: nunca vai para log nem para o banco. */
const PAGADOR = { first_name: 'Zzqquempagou', cpf: '11144477735', email: 'zzq.pagou@example.com' };

const assinar = (id: string, requestId: string | null = REQUEST_ID, ts = TS, secret = SECRET) =>
  createHmac('sha256', secret)
    .update(buildManifest(id, requestId, ts))
    .digest('hex');

/** Resposta do `GET /v1/orders/{id}` no formato da Orders API. */
function orderDoGateway(opts: {
  id?: string;
  orderStatus?: string;
  paymentStatus?: string;
  amountCents?: number;
}) {
  const amount = ((opts.amountCents ?? PRECO) / 100).toFixed(2);
  return {
    id: opts.id ?? REF,
    status: opts.orderStatus ?? 'processed',
    total_amount: amount,
    transactions: {
      payments: [
        {
          id: 'PAY01JFICTICIO',
          amount,
          status: opts.paymentStatus ?? 'processed',
          date_approved: '2026-12-04T14:58:00.000Z',
          payer: {
            first_name: PAGADOR.first_name,
            email: PAGADOR.email,
            identification: { type: 'CPF', number: PAGADOR.cpf },
          },
        },
      ],
    },
  };
}

type Gateway = { kind: 'responde'; body: unknown; status?: number } | { kind: 'fora_do_ar' };

function setup(
  opts: {
    orderStatus?: OrderStatus;
    paymentStatus?: PaymentStatus;
    gateway?: Gateway;
    semPagamento?: boolean;
  } = {},
) {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository(orders);
  const gatewayUrls: string[] = [];
  let gateway: Gateway = opts.gateway ?? { kind: 'responde', body: orderDoGateway({}) };
  const provider = new MercadoPagoProvider({
    environment: 'development',
    accessToken: ACCESS_TOKEN,
    webhookSecret: SECRET,
    now: () => AGORA,
    fetch: async (input) => {
      gatewayUrls.push(String(input));
      if (gateway.kind === 'fora_do_ar') throw new TypeError('fetch failed');
      return new Response(JSON.stringify(gateway.body), {
        status: gateway.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const deps: Deps = {
    orders,
    payments,
    paymentProvider: provider,
    files: {} as FileStorage,
    clock: new FakeClock(AGORA),
    captcha: new FakeCaptcha('ok'),
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: 'hash-ficticio-do-token',
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: PRECO,
      now: AGORA,
    }),
    status: opts.orderStatus ?? 'awaiting_payment',
  };
  orders.seed(order);
  const payment: Payment = {
    id: crypto.randomUUID(),
    orderId: order.id,
    provider: 'mercadopago',
    providerRef: REF,
    method: 'pix',
    amountCents: PRECO,
    status: opts.paymentStatus ?? 'pending',
    createdAt: AGORA,
    paidAt: null,
    pixCopyPaste: '00020126BRCODEFICTICIO6304ABCD',
    pixQrPngBase64: null,
    pixExpiresAt: new Date(AGORA.getTime() + 30 * 60 * 1000),
  };
  if (!opts.semPagamento) payments.seed(payment);
  const api = createApi(() => deps);

  /** POST cru: o teste escolhe URL, cabeçalhos e corpo. */
  const post = (
    query: string,
    headers: Record<string, string>,
    body: string = JSON.stringify({ type: 'order', action: 'order.processed', data: { id: REF } }),
  ) =>
    api.request(`/api/webhooks/pix${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });

  /** POST assinado corretamente para `REF`. */
  const postValido = (body?: string) =>
    post(
      `?data.id=${REF}&type=order`,
      { 'x-signature': `ts=${TS},v1=${assinar(REF)}`, 'x-request-id': REQUEST_ID },
      body,
    );

  return {
    api,
    post,
    postValido,
    orders,
    payments,
    order,
    payment,
    gatewayUrls,
    setGateway: (g: Gateway) => {
      gateway = g;
    },
  };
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

function limparLogs() {
  for (const spy of logSpies) spy.mockClear();
}

/** O que nunca pode aparecer no log, em nenhum caminho. */
function expectLogsSemSegredosNemDadosPessoais(extras: string[] = []) {
  const text = allLogText();
  for (const proibido of [
    SECRET,
    ACCESS_TOKEN,
    REQUEST_ID,
    'hash-ficticio-do-token',
    'zzq.ficticio@example.com',
    PAGADOR.first_name,
    PAGADOR.cpf,
    PAGADOR.email,
    ...MARCADORES_PESSOAIS,
    ...extras,
  ]) {
    expect(text, `log contém "${proibido}"`).not.toContain(proibido);
  }
}

async function statusDoPedido(t: ReturnType<typeof setup>) {
  return (await t.orders.findById(t.order.id))?.status;
}

describe('webhook: ataques à assinatura (HMAC real)', () => {
  it('assinatura válida de OUTRA cobrança reaproveitada com o nosso data.id: 401, gateway não consultado', async () => {
    const t = setup();

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(OUTRO_REF)}`,
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(401);
    expect(t.gatewayUrls).toEqual([]);
    expect(await statusDoPedido(t)).toBe('awaiting_payment');
  });

  it('assinatura forjada com segredo errado: 401', async () => {
    const t = setup();

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(REF, REQUEST_ID, TS, 'segredo-chutado')}`,
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(401);
    expect(t.gatewayUrls).toEqual([]);
  });

  it('x-request-id trocado mantendo a assinatura: 401', async () => {
    const t = setup();

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(REF)}`,
      'x-request-id': 'outro-request-id',
    });

    expect(res.status).toBe(401);
  });

  it('x-request-id removido mantendo a assinatura (que o incluía): 401', async () => {
    const t = setup();

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(REF)}`,
    });

    expect(res.status).toBe(401);
  });

  it('data.id duplicado na query: vale o primeiro, e só com a assinatura dele', async () => {
    const t = setup();

    const assinadoPeloPrimeiro = await t.post(`?data.id=${REF}&data.id=${OUTRO_REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(REF)}`,
      'x-request-id': REQUEST_ID,
    });
    expect(assinadoPeloPrimeiro.status).toBe(200);
    expect(t.gatewayUrls).toEqual([`https://api.mercadopago.com/v1/orders/${REF}`]);

    const assinadoPeloSegundo = await t.post(`?data.id=${REF}&data.id=${OUTRO_REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(OUTRO_REF)}`,
      'x-request-id': REQUEST_ID,
    });
    expect(assinadoPeloSegundo.status).toBe(401);
    expect(t.gatewayUrls).toHaveLength(1);
  });

  it('data.id percent-encoded: a assinatura vale para o id decodificado, que é o processado', async () => {
    const t = setup();
    // "ORD01J..." com o "O" escrito como %4F.
    const codificado = `%4F${REF.slice(1)}`;

    const res = await t.post(`?data.id=${codificado}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(REF)}`,
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(200);
    expect(t.gatewayUrls).toEqual([`https://api.mercadopago.com/v1/orders/${REF}`]);
  });

  it.each([
    ['path traversal codificado', '%2E%2E%2Fv1%2Fpayments'],
    ['% solto', `${REF}%`],
    ['%25 vira % literal', `${REF}%25`],
    ['query injetada', `${REF}%3Fx%3D1`],
    ['barra codificada', `${REF}%2Fx`],
    ['nulo codificado', `${REF}%00`],
    ['espaço', `${REF}%20`],
  ])('data.id com encoding malicioso (%s): 401, nada vai para a URL do gateway', async (_, id) => {
    const t = setup();
    // Mesmo assinando exatamente o que a query decodifica, o formato é recusado antes.
    const decodificado = new URLSearchParams(`data.id=${id}`).get('data.id') ?? '';

    const res = await t.post(`?data.id=${id}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(decodificado)}`,
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(401);
    expect(t.gatewayUrls).toEqual([]);
  });

  it('id no corpo diferente do da query: o da query (assinado) vence, o do corpo é ignorado', async () => {
    const t = setup();

    const res = await t.postValido(
      JSON.stringify({ type: 'order', data: { id: OUTRO_REF }, id: OUTRO_REF }),
    );

    expect(res.status).toBe(200);
    expect(t.gatewayUrls).toEqual([`https://api.mercadopago.com/v1/orders/${REF}`]);
    expect(await statusDoPedido(t)).toBe('paid');
    expect(allLogText()).not.toContain(OUTRO_REF);
  });

  it('corpo vazio com tópico na query e assinatura válida: processa normalmente', async () => {
    const t = setup();

    const res = await t.postValido('');

    expect(res.status).toBe(200);
    expect(await statusDoPedido(t)).toBe('paid');
  });

  it('corpo vazio sem tópico em lugar nenhum: 200 ignorado, gateway não consultado', async () => {
    const t = setup();

    const res = await t.post(
      `?data.id=${REF}`,
      { 'x-signature': `ts=${TS},v1=${assinar(REF)}`, 'x-request-id': REQUEST_ID },
      '',
    );

    expect(res.status).toBe(200);
    expect(t.gatewayUrls).toEqual([]);
    expect(await statusDoPedido(t)).toBe('awaiting_payment');
  });

  it.each([
    [
      'ts repetido: o último (não assinado) vale',
      () => `ts=${TS},v1=${assinar(REF)},ts=${Number(TS) + 1}`,
    ],
    [
      'ts repetido: assinatura velha válida + ts novo para passar na janela',
      () => {
        const velho = String(Number(TS) - 3600);
        return `ts=${velho},v1=${assinar(REF, REQUEST_ID, velho)},ts=${TS}`;
      },
    ],
    ['v1 repetido: forjado por último', () => `ts=${TS},v1=${assinar(REF)},v1=${'0'.repeat(64)}`],
    ['só v2 (versão que não conhecemos)', () => `ts=${TS},v2=${assinar(REF)}`],
    ['v1 vazio', () => `ts=${TS},v1=`],
    ['ts vazio', () => `ts=,v1=${assinar(REF)}`],
    ['v1 em maiúsculas (o SDK gera minúsculas)', () => `ts=${TS},v1=${assinar(REF).toUpperCase()}`],
    ['separador ; em vez de ,', () => `ts=${TS};v1=${assinar(REF)}`],
    ['v1 com prefixo sha256=', () => `ts=${TS},v1=sha256=${assinar(REF)}`],
    ['ts negativo', () => `ts=-${TS},v1=${assinar(REF, REQUEST_ID, `-${TS}`)}`],
    ['ts com fração', () => `ts=${TS}.0,v1=${assinar(REF, REQUEST_ID, `${TS}.0`)}`],
    ['cabeçalho gigante (64 KB)', () => `ts=${TS},v1=${assinar(REF)},${'x'.repeat(64 * 1024)}`],
  ])('x-signature malformado (%s): 401, gateway não consultado', async (_, header) => {
    const t = setup();

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': header(),
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'invalid_signature' });
    expect(t.gatewayUrls).toEqual([]);
    expect(await statusDoPedido(t)).toBe('awaiting_payment');
  });

  it('chaves em maiúsculas e espaços em volta não atrapalham uma assinatura válida', async () => {
    const t = setup();

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `  TS = ${TS} ,  V1 = ${assinar(REF)}  `,
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(200);
    expect(await statusDoPedido(t)).toBe('paid');
  });

  it('chaves repetidas com o mesmo par válido não mudam o resultado', async () => {
    const t = setup();
    const par = `ts=${TS},v1=${assinar(REF)}`;

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `${par},${par}`,
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(200);
  });

  it('x-request-id gigante (64 KB): 401 sem calcular nada', async () => {
    const t = setup();
    const gigante = 'r'.repeat(64 * 1024);

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${assinar(REF, gigante)}`,
      'x-request-id': gigante,
    });

    expect(res.status).toBe(401);
  });

  it('qualquer caractere trocado na assinatura válida é recusado (todas as 64 posições)', async () => {
    const t = setup();
    const v1 = assinar(REF);

    for (let i = 0; i < v1.length; i++) {
      const trocado = v1.slice(0, i) + (v1[i] === 'a' ? 'b' : 'a') + v1.slice(i + 1);
      const res = await t.post(`?data.id=${REF}&type=order`, {
        'x-signature': `ts=${TS},v1=${trocado}`,
        'x-request-id': REQUEST_ID,
      });
      expect(res.status, `posição ${i}`).toBe(401);
    }
    expect(t.gatewayUrls).toEqual([]);
  });

  it('replay da mesma assinatura válida dentro da janela não confirma duas vezes', async () => {
    const t = setup();

    const respostas = [];
    for (let i = 0; i < 5; i++) respostas.push((await t.postValido()).status);

    expect(respostas).toEqual([200, 200, 200, 200, 200]);
    expect(t.payments.confirmCalls).toHaveLength(1);
    // Depois de pago, o replay nem consulta o gateway.
    expect(t.gatewayUrls).toHaveLength(1);
  });

  it('replay da assinatura válida depois da janela de 5 min: 401', async () => {
    const t = setup();
    const ts = String(Math.floor((AGORA.getTime() - SIGNATURE_TOLERANCE_MS) / 1000) - 1);

    const res = await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `ts=${ts},v1=${assinar(REF, REQUEST_ID, ts)}`,
      'x-request-id': REQUEST_ID,
    });

    expect(res.status).toBe(401);
  });
});

describe('webhook: valor e status que a API devolve (adaptador real)', () => {
  it.each([
    ['1 centavo a menos', { amountCents: PRECO - 1 }],
    ['1 centavo a mais', { amountCents: PRECO + 1 }],
    ['valor zero', { amountCents: 0 }],
  ])('API diz paga com %s: 200, não libera, log amount_mismatch', async (_, gw) => {
    const t = setup({ gateway: { kind: 'responde', body: orderDoGateway(gw) } });

    const res = await t.postValido();

    expect(res.status).toBe(200);
    expect(await statusDoPedido(t)).toBe('awaiting_payment');
    expect(t.payments.all()[0].status).toBe('pending');
    expect(logLines()).toContainEqual(
      expect.objectContaining({ level: 'error', event: 'webhook.amount_mismatch' }),
    );
  });

  it('API responde com outra cobrança (outro id): 503, não libera', async () => {
    const t = setup({ gateway: { kind: 'responde', body: orderDoGateway({ id: OUTRO_REF }) } });

    const res = await t.postValido();

    expect(res.status).toBe(503);
    expect(await statusDoPedido(t)).toBe('awaiting_payment');
    expect(t.payments.all()[0].status).toBe('pending');
  });

  it.each([
    ['desconhecido', 'em_analise_zzq', 'em_analise_zzq'],
    ['vazio', '', ''],
    ['aguardando', 'action_required', 'action_required'],
    ['estornado', 'refunded', 'refunded'],
    ['cancelado', 'canceled', 'canceled'],
    ['pago na order mas estornado no pagamento', 'processed', 'refunded'],
    ['pago na order mas recusado no pagamento', 'processed', 'rejected'],
  ])(
    'status %s na API: 200, nada muda e nunca grava failed',
    async (_, orderStatus, paymentStatus) => {
      const t = setup({
        gateway: { kind: 'responde', body: orderDoGateway({ orderStatus, paymentStatus }) },
      });

      const res = await t.postValido();

      expect(res.status).toBe(200);
      expect(await statusDoPedido(t)).toBe('awaiting_payment');
      expect(t.payments.all()[0]).toMatchObject({ status: 'pending', paidAt: null });
    },
  );

  it('paga sem date_approved nem last_updated_date: confirma com o relógio', async () => {
    const body = orderDoGateway({});
    delete (body.transactions.payments[0] as { date_approved?: string }).date_approved;
    const t = setup({ gateway: { kind: 'responde', body } });

    const res = await t.postValido();

    expect(res.status).toBe(200);
    expect(t.payments.all()[0]).toMatchObject({ status: 'paid', paidAt: AGORA });
  });

  it.each([
    ['rede caiu', { kind: 'fora_do_ar' } as const],
    ['HTTP 500', { kind: 'responde', body: { message: 'erro' }, status: 500 } as const],
    ['HTTP 429', { kind: 'responde', body: {}, status: 429 } as const],
    ['JSON sem campos', { kind: 'responde', body: {} } as const],
  ])('API fora do ar (%s): 503 sem mudar nada; quando volta, confirma', async (_, gw) => {
    const t = setup({ gateway: gw });

    const res = await t.postValido();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'provider_unavailable' });
    expect(await statusDoPedido(t)).toBe('awaiting_payment');
    expect(t.payments.all()[0]).toMatchObject({ status: 'pending', paidAt: null });
    expect(t.payments.confirmCalls).toEqual([]);

    t.setGateway({ kind: 'responde', body: orderDoGateway({}) });
    expect((await t.postValido()).status).toBe(200);
    expect(await statusDoPedido(t)).toBe('paid');
  });

  it('pagamento refunded no nosso banco e API diz paga: 200, não libera', async () => {
    const t = setup({ paymentStatus: 'refunded' });

    expect((await t.postValido()).status).toBe(200);

    expect(await statusDoPedido(t)).toBe('awaiting_payment');
    expect(t.payments.all()[0].status).toBe('refunded');
  });

  it('pedido expired (limpeza) e API diz paga: 200, pedido continua expired, log de estorno', async () => {
    const t = setup({ orderStatus: 'expired' });

    expect((await t.postValido()).status).toBe(200);

    expect(await statusDoPedido(t)).toBe('expired');
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'payment.refund_required',
      order_id: t.order.id,
      payment_id: t.payment.id,
      provider_ref: REF,
    });
  });
});

describe('webhook: logs e respostas', () => {
  it('assinatura inválida: o log não tem provider_ref nem nada da requisição', async () => {
    const t = setup();

    await t.post(`?data.id=${REF}&type=order`, {
      'x-signature': `ts=${TS},v1=${'0'.repeat(64)}`,
      'x-request-id': REQUEST_ID,
    });

    expect(logLines()).toEqual([
      { level: 'warn', event: 'webhook.invalid_signature', error: 'bad_hmac' },
    ]);
    expect(allLogText()).not.toContain(REF);
    expectLogsSemSegredosNemDadosPessoais(['0'.repeat(64)]);
  });

  it('caminho feliz: log sem segredo, assinatura, request-id, token, e-mail nem pagador', async () => {
    const t = setup();

    await t.postValido(
      JSON.stringify({ type: 'order', data: { id: REF }, payer: { email: PAGADOR.email } }),
    );

    expect(await statusDoPedido(t)).toBe('paid');
    expectLogsSemSegredosNemDadosPessoais([assinar(REF)]);
  });

  it('nada do pagador que a API devolve vai para o banco', async () => {
    const t = setup();

    await t.postValido();

    const banco = JSON.stringify({ orders: t.orders.all(), payments: t.payments.all() });
    for (const dado of [PAGADOR.first_name, PAGADOR.cpf, PAGADOR.email]) {
      expect(banco).not.toContain(dado);
    }
  });

  it('corpo com exatamente 16 KB passa do limite de tamanho', async () => {
    const t = setup();
    const base = JSON.stringify({ type: 'order', data: { id: REF }, pad: '' });
    const body = base.replace(
      '"pad":""',
      `"pad":"${'x'.repeat(MAX_WEBHOOK_BODY_BYTES - base.length)}"`,
    );
    expect(new TextEncoder().encode(body).length).toBe(MAX_WEBHOOK_BODY_BYTES);

    const res = await t.postValido(body);

    expect(res.status).toBe(200);
  });

  it('limite conta bytes, não caracteres: 8.193 "ç" (16.386 bytes) → 413', async () => {
    const t = setup();

    const res = await t.postValido('ç'.repeat(MAX_WEBHOOK_BODY_BYTES / 2 + 1));

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(t.gatewayUrls).toEqual([]);
    expect(await statusDoPedido(t)).toBe('awaiting_payment');
  });

  it('preflight OPTIONS de outra origem: sem nenhum cabeçalho de CORS', async () => {
    const t = setup();

    const res = await t.api.request(`/api/webhooks/pix?data.id=${REF}`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-signature',
      },
    });

    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('access-control-allow-methods')).toBeNull();
    expect(res.headers.get('access-control-allow-headers')).toBeNull();
  });

  it('respostas com nosniff e sem detalhes internos', async () => {
    const t = setup({ gateway: { kind: 'fora_do_ar' } });

    const res = await t.postValido();

    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toBe(JSON.stringify({ error: 'provider_unavailable' }));
  });
});

/**
 * GARANTIA CENTRAL: não existe caminho para `paid` sem
 *   assinatura válida + `getCharge` pago + mesma cobrança + valor = price_cents
 *   (+ pagamento `pending` e pedido `awaiting_payment`).
 * Combina todas as variações de cada entrada (produto cartesiano) e confere a regra em
 * cada combinação, com assinatura HMAC e adaptador reais.
 */
describe('propriedade: só vira paid com assinatura válida + API paga + valor certo', () => {
  type Assinatura =
    | 'valida'
    | 'segredo_errado'
    | 'sem_cabecalho'
    | 'ts_vencido'
    | 'de_outro_id'
    | 'request_id_trocado'
    | 'v1_forjado';
  const ASSINATURAS: Assinatura[] = [
    'valida',
    'segredo_errado',
    'sem_cabecalho',
    'ts_vencido',
    'de_outro_id',
    'request_id_trocado',
    'v1_forjado',
  ];

  function headersDe(assinatura: Assinatura): Record<string, string> {
    const velho = String(Number(TS) - 6 * 60);
    switch (assinatura) {
      case 'valida':
        return { 'x-signature': `ts=${TS},v1=${assinar(REF)}`, 'x-request-id': REQUEST_ID };
      case 'segredo_errado':
        return {
          'x-signature': `ts=${TS},v1=${assinar(REF, REQUEST_ID, TS, 'outro')}`,
          'x-request-id': REQUEST_ID,
        };
      case 'sem_cabecalho':
        return { 'x-request-id': REQUEST_ID };
      case 'ts_vencido':
        return {
          'x-signature': `ts=${velho},v1=${assinar(REF, REQUEST_ID, velho)}`,
          'x-request-id': REQUEST_ID,
        };
      case 'de_outro_id':
        return { 'x-signature': `ts=${TS},v1=${assinar(OUTRO_REF)}`, 'x-request-id': REQUEST_ID };
      case 'request_id_trocado':
        return { 'x-signature': `ts=${TS},v1=${assinar(REF)}`, 'x-request-id': 'zzq-outro' };
      case 'v1_forjado':
        return { 'x-signature': `ts=${TS},v1=${'f'.repeat(64)}`, 'x-request-id': REQUEST_ID };
    }
  }

  interface RespostaApi {
    nome: string;
    gateway: Gateway;
    confirma: boolean;
  }
  const STATUS_API: { nome: string; order: string; payment: string; pago: boolean }[] = [
    { nome: 'processed', order: 'processed', payment: 'processed', pago: true },
    { nome: 'approved', order: 'action_required', payment: 'approved', pago: true },
    { nome: 'action_required', order: 'action_required', payment: 'action_required', pago: false },
    { nome: 'refunded', order: 'refunded', payment: 'refunded', pago: false },
    { nome: 'canceled', order: 'canceled', payment: 'canceled', pago: false },
    { nome: 'desconhecido', order: 'zzq_status', payment: 'zzq_status', pago: false },
  ];
  const RESPOSTAS_API: RespostaApi[] = [
    ...STATUS_API.flatMap((s) =>
      [-1, 0, 1].flatMap((delta) =>
        [REF, OUTRO_REF].map((id) => ({
          nome: `${s.nome}/valor${delta >= 0 ? '+' : ''}${delta}/${id === REF ? 'mesmo_id' : 'outro_id'}`,
          gateway: {
            kind: 'responde' as const,
            body: orderDoGateway({
              id,
              orderStatus: s.order,
              paymentStatus: s.payment,
              amountCents: PRECO + delta,
            }),
          },
          confirma: s.pago && delta === 0 && id === REF,
        })),
      ),
    ),
    { nome: 'fora_do_ar', gateway: { kind: 'fora_do_ar' }, confirma: false },
    {
      nome: 'http_500',
      gateway: { kind: 'responde', body: orderDoGateway({}), status: 500 },
      confirma: false,
    },
  ];
  const STATUS_PAGAMENTO: PaymentStatus[] = ['pending', 'failed', 'refunded'];
  const STATUS_PEDIDO: OrderStatus[] = [
    'awaiting_payment',
    'draft',
    'paid',
    'delivered',
    'expired',
  ];

  it(
    `${ASSINATURAS.length * RESPOSTAS_API.length * STATUS_PAGAMENTO.length * STATUS_PEDIDO.length} combinações: pedido vira paid se e somente se todas as condições valem`,
    { timeout: 60_000 },
    async () => {
      let liberados = 0;
      for (const assinatura of ASSINATURAS) {
        for (const api of RESPOSTAS_API) {
          for (const statusPagamento of STATUS_PAGAMENTO) {
            for (const statusPedido of STATUS_PEDIDO) {
              const caso = `${assinatura} | ${api.nome} | pagamento ${statusPagamento} | pedido ${statusPedido}`;
              limparLogs();
              const t = setup({
                gateway: api.gateway,
                paymentStatus: statusPagamento,
                orderStatus: statusPedido,
              });

              const res = await t.post(`?data.id=${REF}&type=order`, headersDe(assinatura));

              const assinaturaOk = assinatura === 'valida';
              const deveLiberar =
                assinaturaOk &&
                api.confirma &&
                statusPagamento === 'pending' &&
                statusPedido === 'awaiting_payment';
              const pagamentoDeveVirarPago =
                assinaturaOk && api.confirma && statusPagamento === 'pending';

              // Pedido: só muda para paid quando tudo vale; senão, fica como estava.
              expect(await statusDoPedido(t), caso).toBe(deveLiberar ? 'paid' : statusPedido);
              // Pagamento: só sai de pending com a API confirmando (dinheiro entrou de fato).
              const [pagamento] = t.payments.all();
              expect(pagamento.status, caso).toBe(
                pagamentoDeveVirarPago ? 'paid' : statusPagamento,
              );
              if (!pagamentoDeveVirarPago) expect(pagamento.paidAt, caso).toBeNull();

              // Assinatura inválida: nem consulta o gateway.
              if (!assinaturaOk) expect(t.gatewayUrls, caso).toEqual([]);

              // Resposta mínima e status esperado.
              const corpo: unknown = await res.json();
              if (!assinaturaOk) {
                expect(res.status, caso).toBe(401);
                expect(corpo, caso).toEqual({ error: 'invalid_signature' });
              } else if (res.status === 200) {
                expect(corpo, caso).toEqual({ ok: true });
              } else {
                expect(res.status, caso).toBe(503);
                expect(Object.keys(corpo as object), caso).toEqual(['error']);
              }

              // Estorno manual: dinheiro entrou (pagamento pending → paid) sem liberar pedido.
              const pediuEstorno = logLines().some((l) => l.event === 'payment.refund_required');
              expect(pediuEstorno, caso).toBe(pagamentoDeveVirarPago && !deveLiberar);

              // Logs: provider_ref só depois de assinatura válida; nunca segredo ou pagador.
              if (!assinaturaOk) expect(allLogText(), caso).not.toContain(REF);
              expectLogsSemSegredosNemDadosPessoais();

              if (deveLiberar) liberados++;
            }
          }
        }
      }
      // Sanidade: a combinação "tudo certo" existe (2 status pagos × mesmo id × valor exato).
      expect(liberados).toBe(2);
    },
  );
});
