/**
 * `GET /api/orders/current/data` ("Confira seus dados"): os dados do pedido para leitura
 * na tela da prévia. Mesmo 404 das outras rotas do pedido, `no-store`, nada no log e a
 * prévia em PDF continua idêntica byte a byte.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { newDraftOrder, UNPAID_RETENTION_HOURS, type Order } from '../../../src/domain/orders';
import type { FileStorage, PaymentRepository } from '../../../src/domain/ports';
import { generateToken, hashToken } from '../../../src/domain/token';
import { templates } from '../../../src/templates';
import { recibo } from '../../../src/templates/recibo';
import {
  CPF_PAGADOR_DIGITOS,
  FakeCaptcha,
  MARCADORES_PESSOAIS,
  reciboFormData,
} from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';

const AGORA = '2026-12-03T15:00:00.000Z';
const HOUR_MS = 60 * 60 * 1000;
const NOT_FOUND = { error: 'not_found' };

function setup() {
  const orders = new InMemoryOrderRepository();
  const clock = new FakeClock(AGORA);
  const deps: Deps = {
    orders,
    payments: {} as PaymentRepository,
    paymentProvider: new FakePaymentProvider(),
    files: {} as FileStorage,
    clock,
    captcha: new FakeCaptcha('ok'),
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  return { api: createApi(() => deps), deps, orders, clock };
}

type Api = ReturnType<typeof setup>['api'];

async function seedOrder(orders: InMemoryOrderRepository, overrides: Partial<Order> = {}) {
  const token = generateToken();
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(token),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: new Date(AGORA),
    }),
    ...overrides,
  };
  orders.seed(order);
  return { token, order };
}

function getData(api: Api, authorization?: string) {
  return api.request('/api/orders/current/data', {
    headers: authorization === undefined ? {} : { authorization },
  });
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

const allLogs = () =>
  logSpies.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' '))).join('\n');

describe('GET /api/orders/current/data: sucesso', () => {
  it('awaiting_payment → 200 com as seções, mas SEM values (lá não existe "Corrigir dados")', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders, { status: 'awaiting_payment' });

    const res = await getData(api, `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { sections: { label: string | null }[] };
    expect(Object.keys(body).sort()).toEqual(['sections', 'templateId']);
    expect(body.sections.map((s) => s.label)).toEqual([
      'Quem pagou',
      'Quem recebeu',
      'Pagamento',
      'Assinatura',
    ]);
  });

  it.each(['draft'] as const)('%s → 200 com seções, valores e no-store', async (status) => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders, { status });

    const res = await getData(api, `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    const body = (await res.json()) as {
      templateId: string;
      sections: { label: string | null; items: { label: string; value: string }[] }[];
      values: Record<string, unknown>;
    };
    expect(Object.keys(body).sort()).toEqual(['sections', 'templateId', 'values']);
    expect(body.templateId).toBe('recibo');
    expect(body.sections.map((s) => s.label)).toEqual([
      'Quem pagou',
      'Quem recebeu',
      'Pagamento',
      'Assinatura',
    ]);
    expect(body.sections[0]?.items[1]).toEqual({
      label: 'CPF ou CNPJ de quem pagou',
      value: 'CPF 529.982.247-25',
    });
    // Valores normalizados (o que o servidor gravaria), não o texto com máscara.
    expect(body.values.payerDocument).toBe(CPF_PAGADOR_DIGITOS);
    expect(body.values.amount).toBe(150_000);
  });

  it('não loga o token nem os dados (sucesso e 404)', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);

    await getData(api, `Bearer ${token}`);
    await getData(api, `Bearer ${generateToken()}`);

    const logs = allLogs();
    expect(logs).not.toContain(token);
    for (const marcador of MARCADORES_PESSOAIS) expect(logs).not.toContain(marcador);
  });

  it('não altera o pedido', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);
    const antes = orders.all();

    await getData(api, `Bearer ${token}`);

    expect(orders.all()).toEqual(antes);
  });

  it('token na query string não é aceito (só no cabeçalho)', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);

    const res = await api.request(`/api/orders/current/data?token=${token}`);

    expect(res.status).toBe(404);
  });
});

describe('GET /api/orders/current/data: o mesmo 404 de sempre', () => {
  it('todos os casos dão exatamente a mesma resposta (status, corpo e cabeçalhos)', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);
    const vencido = await seedOrder(orders, {
      createdAt: new Date(new Date(AGORA).getTime() - UNPAID_RETENTION_HOURS * HOUR_MS),
    });
    const statusExpired = await seedOrder(orders, { status: 'expired' });
    const apagado = await seedOrder(orders, { formData: null });
    const pago = await seedOrder(orders, { status: 'paid' });
    const entregue = await seedOrder(orders, { status: 'delivered', pdfKey: 'pdf/zzq' });

    const casos: [string, string | undefined][] = [
      ['sem Authorization', undefined],
      ['Bearer vazio', 'Bearer '],
      ['esquema Basic', `Basic ${token}`],
      ['token mal formado', 'Bearer lixo'],
      ['token truncado', `Bearer ${token.slice(0, -1)}`],
      ['token desconhecido', `Bearer ${generateToken()}`],
      ['não pago há 48 h', `Bearer ${vencido.token}`],
      ['status expired', `Bearer ${statusExpired.token}`],
      ['dados já apagados', `Bearer ${apagado.token}`],
      ['pago', `Bearer ${pago.token}`],
      ['entregue', `Bearer ${entregue.token}`],
    ];

    const reference = await getData(api, `Bearer ${generateToken()}`);
    const referenceHeaders = [...reference.headers.entries()];
    for (const [caso, authorization] of casos) {
      const res = await getData(api, authorization);
      expect({ caso, status: res.status, body: await res.json() }).toEqual({
        caso,
        status: 404,
        body: NOT_FOUND,
      });
      expect([...res.headers.entries()]).toEqual(referenceHeaders);
    }
    expect(reference.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /api/orders/current/data: falha nossa → 500', () => {
  it('dado gravado que o schema não aceita mais: 500 review_failed, log só com id e nome do erro', async () => {
    const { api, orders } = setup();
    const { token, order } = await seedOrder(orders, {
      formData: reciboFormData({ receiverDocument: '529.982.247-24' }),
    });

    const res = await getData(api, `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(await res.text()).toBe(JSON.stringify({ error: 'review_failed' }));
    expect(res.headers.get('cache-control')).toBe('no-store');
    const errors = vi
      .mocked(console.error)
      .mock.calls.map(([line]) => JSON.parse(String(line)) as unknown);
    expect(errors).toContainEqual({
      level: 'error',
      event: 'order.review_failed',
      order_id: order.id,
      error: 'ZodError',
    });
    const logs = allLogs();
    expect(logs).not.toContain(token);
    for (const marcador of MARCADORES_PESSOAIS) expect(logs).not.toContain(marcador);
  });
});

describe('prévia em PDF não muda com a rota nova', () => {
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  it('mesmos bytes antes e depois de ler os dados, e iguais aos do template direto', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);
    const preview = async () =>
      new Uint8Array(
        await (
          await api.request('/api/orders/current/preview', {
            headers: { authorization: `Bearer ${token}` },
          })
        ).arrayBuffer(),
      );

    const antes = await preview();
    await getData(api, `Bearer ${token}`);
    const depois = await preview();
    const direto = await recibo.generate(reciboFormData(), {
      preview: true,
      createdAt: new Date(AGORA),
    });

    expect(sha256(depois)).toBe(sha256(antes));
    expect(sha256(antes)).toBe(sha256(direto));
  });
});

describe('GET /api/orders/current/data: nenhuma falha leva dado ao log ou à resposta', () => {
  it('versão gravada sumiu do registro: 500 review_failed, log só com id e nome do erro', async () => {
    const { api, orders } = setup();
    const { token, order } = await seedOrder(orders, { templateVersion: 99 });

    const res = await getData(api, `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(await res.text()).toBe(JSON.stringify({ error: 'review_failed' }));
    const errors = vi
      .mocked(console.error)
      .mock.calls.map(([line]) => JSON.parse(String(line)) as unknown);
    expect(errors).toEqual([
      { level: 'error', event: 'order.review_failed', order_id: order.id, error: 'Error' },
    ]);
    const logs = allLogs();
    expect(logs).not.toContain(token);
    for (const marcador of MARCADORES_PESSOAIS) expect(logs).not.toContain(marcador);
  });

  it('banco fora do ar com dados na mensagem do erro: 500 genérico, log só com o nome do erro', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);
    // Como o Drizzle: a mensagem traz a query e os parâmetros (que podem ser dados pessoais).
    vi.spyOn(orders, 'findByTokenHash').mockRejectedValue(
      new Error(`D1_ERROR: select ... params: ${MARCADORES_PESSOAIS.join(', ')}`),
    );

    const res = await getData(api, `Bearer ${token}`);

    expect(res.status).toBe(500);
    const body = await res.text();
    expect(body).toBe(JSON.stringify({ error: 'internal_error' }));
    const logs = allLogs();
    expect(logs).toContain('api.unhandled_error');
    expect(logs).not.toContain(token);
    for (const marcador of MARCADORES_PESSOAIS) {
      expect(logs).not.toContain(marcador);
      expect(body).not.toContain(marcador);
    }
  });

  it('dado gravado inválido: nem o corpo do 500 nem o log citam o valor recusado', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders, {
      formData: reciboFormData({ payerName: 'Zzqpagador\u0000Invalido' }),
    });

    const res = await getData(api, `Bearer ${token}`);

    expect(res.status).toBe(500);
    const body = await res.text();
    const logs = allLogs();
    for (const texto of [body, logs]) {
      expect(texto).not.toContain('Zzqpagador');
      expect(texto).not.toContain('Invalido');
    }
  });
});
