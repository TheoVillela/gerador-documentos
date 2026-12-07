import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { buildDeps, type Deps } from '../../src/api/deps';
import { orders, payments } from '../../src/db/schema';
import { RETENTION_DAYS, UNPAID_RETENTION_HOURS } from '../../src/domain/orders';
import { generateToken } from '../../src/domain/token';
import { purgeExpiredOrders } from '../../src/domain/use-cases/purge-expired-orders';
import { createDb, type Db } from '../../src/infra/d1/db';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { R2FileStorage } from '../../src/infra/r2-file-storage';
import {
  CPF_PAGADOR_DIGITOS,
  FakeCaptcha,
  MARCADORES_PESSOAIS,
  reciboFormData,
} from '../helpers/order-fixtures';
import { FakeMailer, tokenFromMessage } from '../unit/helpers/fake-mailer';
import { FakePaymentProvider } from '../unit/helpers/fake-payment-provider';
import { createTestPlatform } from './helpers/d1';
import { DOCUMENT_PRICE_CENTS } from '../../src/domain/pricing';

const SITE = 'https://docgen.example';
const AGORA = new Date('2026-12-03T15:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * `GET /api/orders/current/data` ("Confira seus dados") com D1 e R2 reais e o composition
 * root de verdade. Falsos: relógio (controlado pelo teste), captcha, gateway e Mailer.
 * Pedido criado e pago pelos caminhos reais da API (POST, checkout, webhook), sem atalho
 * no banco. Toda negativa tem de ser idêntica à de um token que nunca existiu.
 */
describe('GET /api/orders/current/data com D1 real', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let api: ReturnType<typeof createApi>;
  let provider: FakePaymentProvider;
  let mailer: FakeMailer;
  let now: Date;
  const clock = { now: () => new Date(now) };

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    api = createApi((env): Deps => ({
      ...buildDeps(env),
      clock,
      paymentProvider: provider,
      captcha: new FakeCaptcha('ok'),
      email: { enabled: true, mailer, siteUrl: SITE },
    }));
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
    now = AGORA;
    provider = new FakePaymentProvider();
    provider.now = () => clock.now();
    mailer = new FakeMailer();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  const allLogs = () =>
    (['log', 'warn', 'error'] as const)
      .flatMap((m) => vi.mocked(console[m]).mock.calls.map((args) => args.map(String).join(' ')))
      .join('\n');

  async function criarPedido(formData: Record<string, unknown> = reciboFormData()) {
    const res = await api.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ templateId: 'recibo', formData, captchaToken: 'captcha-teste' }),
      },
      platform.env,
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { token: string }).token;
  }

  const getData = (token: string) =>
    api.request(
      '/api/orders/current/data',
      { headers: { authorization: `Bearer ${token}` } },
      platform.env,
    );

  async function checkout(token: string) {
    const res = await api.request(
      '/api/orders/current/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ email: 'zzq.ficticio@example.com', captchaToken: 'captcha-teste' }),
      },
      platform.env,
    );
    expect(res.status).toBe(200);
  }

  /** Pedido criado, com Pix gerado e pago pelo webhook: devolve os dois tokens. */
  async function pedidoPago() {
    const tabToken = await criarPedido();
    await checkout(tabToken);
    // O gateway falso numera as cobranças: esta é a primeira (e única) do teste.
    const ref = `ORDTEST${provider.calls.length}`;
    provider.charges.set(ref, {
      providerRef: ref,
      status: 'paid',
      amountCents: DOCUMENT_PRICE_CENTS,
      paidAt: clock.now(),
    });
    provider.webhookResult = { ok: true, providerRef: ref };
    const res = await api.request(
      `/api/webhooks/pix?data.id=${ref}&type=order`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'order', data: { id: ref } }),
      },
      platform.env,
    );
    expect(res.status).toBe(200);
    return { tabToken, emailToken: tokenFromMessage(mailer.only()) };
  }

  /** Resposta de um token que nunca existiu: o molde de toda negativa. */
  async function inexistente() {
    const res = await getData(generateToken());
    return { status: res.status, body: await res.text(), headers: [...res.headers.entries()] };
  }

  async function expectSameAsUnknown(token: string) {
    const res = await getData(token);
    const reference = await inexistente();
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(JSON.stringify({ error: 'not_found' }));
    expect({ status: res.status, headers: [...res.headers.entries()] }).toEqual({
      status: reference.status,
      headers: reference.headers,
    });
    expect(reference.body).toBe(JSON.stringify({ error: 'not_found' }));
  }

  it('pedido criado pela API: o token da aba lê os dados gravados (normalizados) com no-store', async () => {
    const token = await criarPedido();

    const res = await getData(token);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as {
      templateId: string;
      sections: { label: string | null; items: { label: string; value: string }[] }[];
      values: Record<string, unknown>;
    };
    expect(body.templateId).toBe('recibo');
    // O que saiu do D1, não o que foi enviado: CPF só com dígitos.
    expect(body.values.payerDocument).toBe(CPF_PAGADOR_DIGITOS);
    expect(body.sections.flatMap((s) => s.items)).toContainEqual({
      label: 'Valor recebido',
      value: 'R$ 1.500,00',
    });
  });

  it('com o Pix gerado (awaiting_payment) o token da aba ainda lê', async () => {
    const token = await criarPedido();
    await checkout(token);

    const res = await getData(token);
    expect(res.status).toBe(200);
    // Sem "Corrigir dados" depois do Pix: a resposta não traz os valores crus.
    expect(Object.keys((await res.json()) as object).sort()).toEqual(['sections', 'templateId']);
  });

  it('pedido pago: o token do e-mail responde igual a um token inexistente', async () => {
    const { emailToken } = await pedidoPago();

    await expectSameAsUnknown(emailToken);
  });

  it('pedido pago: o token da aba também responde igual a um token inexistente', async () => {
    const { tabToken } = await pedidoPago();

    await expectSameAsUnknown(tabToken);
  });

  it('não pago há 48 h (antes da limpeza): igual a um token inexistente', async () => {
    const token = await criarPedido();
    now = new Date(AGORA.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS);

    await expectSameAsUnknown(token);
  });

  it('um instante antes das 48 h ainda lê', async () => {
    const token = await criarPedido();
    now = new Date(AGORA.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS - 1000);

    expect((await getData(token)).status).toBe(200);
  });

  it('rascunho apagado pela limpeza: igual a um token inexistente', async () => {
    const token = await criarPedido();
    now = new Date(AGORA.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS + 1000);
    await purgeExpiredOrders(
      { orders: new D1OrderRepository(db), files: new R2FileStorage(platform.files), clock },
      { batchSize: 10, maxBatches: 1 },
    );
    // Volta o relógio: o 404 vem do dado apagado, não do prazo.
    now = AGORA;

    await expectSameAsUnknown(token);
  });

  it('pedido pago e apagado pela limpeza de 30 dias: os dois tokens iguais a um inexistente', async () => {
    const { tabToken, emailToken } = await pedidoPago();
    now = new Date(AGORA.getTime() + RETENTION_DAYS * DAY_MS + 1000);
    await purgeExpiredOrders(
      { orders: new D1OrderRepository(db), files: new R2FileStorage(platform.files), clock },
      { batchSize: 10, maxBatches: 1 },
    );

    await expectSameAsUnknown(tabToken);
    await expectSameAsUnknown(emailToken);
  });

  it('nenhum log de leitura ou negativa traz token ou dado pessoal', async () => {
    const { tabToken, emailToken } = await pedidoPago();
    const draft = await criarPedido();

    await getData(draft);
    await getData(tabToken);
    await getData(emailToken);

    const logs = allLogs();
    for (const token of [tabToken, emailToken, draft]) expect(logs).not.toContain(token);
    for (const marcador of MARCADORES_PESSOAIS) expect(logs).not.toContain(marcador);
  });
});
