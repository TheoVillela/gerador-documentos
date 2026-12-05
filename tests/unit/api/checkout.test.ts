import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { MAX_CHECKOUT_BODY_BYTES } from '../../../src/api/orders';
import { newDraftOrder, UNPAID_RETENTION_HOURS, type Order } from '../../../src/domain/orders';
import { PaymentProviderError } from '../../../src/domain/payments/provider';
import type { FileStorage } from '../../../src/domain/ports';
import { generateToken, hashToken } from '../../../src/domain/token';
import { templates } from '../../../src/templates';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../helpers/in-memory-payment-repository';
import { FakeCaptcha, MARCADORES_PESSOAIS, reciboFormData } from '../../helpers/order-fixtures';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';

const AGORA = '2026-12-04T15:00:00.000Z';
const HOUR_MS = 60 * 60 * 1000;
const EMAIL = 'zzq.ficticio@example.com';
const URL = '/api/orders/current/checkout';

async function setup(orderOverrides: Partial<Order> = {}) {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository();
  const captcha = new FakeCaptcha('ok');
  const clock = new FakeClock(AGORA);
  const provider = new FakePaymentProvider();
  provider.now = () => clock.now();
  const deps: Deps = {
    orders,
    payments,
    paymentProvider: provider,
    files: {} as FileStorage,
    clock,
    captcha,
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  const token = generateToken();
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(token),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: null,
      priceCents: 990,
      now: new Date(AGORA),
    }),
    ...orderOverrides,
  };
  orders.seed(order);
  const api = createApi(() => deps);

  const post = (
    payload: unknown = { email: EMAIL, captchaToken: 'captcha-de-teste' },
    headers: Record<string, string> = {},
  ) =>
    api.request(URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...headers,
      },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });

  return { api, post, orders, payments, captcha, clock, provider, order, token };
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

function allLogLines(): string[] {
  return logSpies.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')));
}

function expectNoSecrets(text: string, token: string) {
  for (const marcador of [...MARCADORES_PESSOAIS, EMAIL, token])
    expect(text).not.toContain(marcador);
}

describe('POST /api/orders/current/checkout: sucesso', () => {
  it('200 com status, preço e o Pix (copia e cola, QR, vencimento)', async () => {
    const { post, clock } = await setup();

    const res = await post();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      status: 'awaiting_payment',
      priceCents: 990,
      pix: {
        copyPaste: '00020126BRCODEFICTICIO16304ABCD',
        qrPngBase64: 'iVBORw0KGgo1AAAA',
        expiresAt: new Date(clock.now().getTime() + 30 * 60 * 1000).toISOString(),
      },
    });
  });

  it('segunda chamada devolve o mesmo Pix sem nova cobrança', async () => {
    const { post, provider } = await setup();

    const a = await (await post()).json();
    const b = await (await post()).json();

    expect(b).toEqual(a);
    expect(provider.calls).toHaveLength(1);
  });

  it('a resposta e o log não têm e-mail, token nem dados do formulário', async () => {
    const { post, token, order } = await setup();

    const res = await post();

    expectNoSecrets(await res.text(), token);
    const logs = allLogLines().join('\n');
    expectNoSecrets(logs, token);
    expect(logs).toContain('checkout.created');
    expect(logs).toContain(order.id);
  });

  it('aceita content-type com charset', async () => {
    const { post } = await setup();

    const res = await post(undefined, { 'content-type': 'application/json; charset=utf-8' });

    expect(res.status).toBe(200);
  });
});

describe('POST /api/orders/current/checkout: erros', () => {
  it('415 sem JSON', async () => {
    const { post } = await setup();

    const res = await post('email=x', { 'content-type': 'application/x-www-form-urlencoded' });

    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it('413 com corpo acima do limite, com no-store e sem chamar captcha', async () => {
    const { post, captcha } = await setup();
    const big = JSON.stringify({ email: EMAIL, captchaToken: 'x'.repeat(MAX_CHECKOUT_BODY_BYTES) });

    const res = await post(big);

    expect(res.status).toBe(413);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(captcha.calls).toHaveLength(0);
  });

  it('400 com JSON inválido', async () => {
    const { post } = await setup();

    const res = await post('{nao-e-json');

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_json' });
  });

  it.each([
    ['sem captchaToken', { email: EMAIL }],
    ['sem email', { captchaToken: 't' }],
    ['email não é texto', { email: 1, captchaToken: 't' }],
    ['campo a mais', { email: EMAIL, captchaToken: 't', status: 'paid' }],
    ['captchaToken gigante', { email: EMAIL, captchaToken: 'x'.repeat(2049) }],
    ['lista', [EMAIL]],
  ])('400 invalid_request (%s)', async (_caso, payload) => {
    const { post, captcha } = await setup();

    const res = await post(payload);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
    expect(captcha.calls).toHaveLength(0);
  });

  it('422 invalid_email, sem gastar o captcha', async () => {
    const { post, captcha } = await setup();

    const res = await post({ email: 'sem-arroba', captchaToken: 't' });

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'invalid_email' });
    expect(captcha.calls).toHaveLength(0);
  });

  it('422 para e-mail com 255 caracteres', async () => {
    const { post } = await setup();
    const email = `${'a'.repeat(64)}@${'b'.repeat(186)}.com`;
    expect(email).toHaveLength(255);

    const res = await post({ email, captchaToken: 't' });

    expect(res.status).toBe(422);
  });

  it('403 captcha_failed', async () => {
    const { post, captcha, provider } = await setup();
    captcha.result = 'rejected';

    const res = await post();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'captcha_failed' });
    expect(provider.calls).toHaveLength(0);
  });

  it('503 captcha_unavailable com Retry-After', async () => {
    const { post, captcha } = await setup();
    captcha.result = 'unavailable';

    const res = await post();

    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await res.json()).toEqual({ error: 'captcha_unavailable' });
  });

  it.each([
    ['sem Authorization', {}],
    ['token mal formado', { authorization: 'Bearer curto' }],
    ['token de outro pedido', { authorization: `Bearer ${generateToken()}` }],
  ])('404 not_found (%s)', async (_caso, headers) => {
    const { api } = await setup();

    const res = await api.request(URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ email: EMAIL, captchaToken: 't' }),
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('404 para pedido vencido (48 h sem pagamento)', async () => {
    const { post, clock } = await setup();
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);

    const res = await post();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it.each(['paid', 'delivered'] as const)('409 already_paid (%s)', async (status) => {
    const { post } = await setup({ status });

    const res = await post();

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'already_paid' });
  });

  it('409 loga checkout.rejected com o order_id (sem e-mail nem token)', async () => {
    const { post, order, token } = await setup({ status: 'paid' });

    await post();

    const line = allLogLines().find((l) => l.includes('checkout.rejected'));
    expect(line).toBeDefined();
    expect(JSON.parse(line ?? '{}')).toEqual({
      level: 'info',
      event: 'checkout.rejected',
      error: 'already_paid',
      order_id: order.id,
    });
    expectNoSecrets(allLogLines().join(' '), token);
  });

  it('422 loga checkout.rejected sem order_id (o pedido nem foi buscado)', async () => {
    const { post } = await setup();

    await post({ email: 'sem-arroba', captchaToken: 't' });

    const line = allLogLines().find((l) => l.includes('checkout.rejected'));
    expect(JSON.parse(line ?? '{}')).not.toHaveProperty('order_id');
  });

  it('502 payment_provider_unavailable; log só com order_id, código e status do gateway', async () => {
    const { post, provider, token, order } = await setup();
    provider.failWith = new PaymentProviderError('http_error', 503);

    const res = await post();

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'payment_provider_unavailable' });
    const line = allLogLines().find((l) => l.includes('checkout.provider_failed'));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toEqual({
      level: 'error',
      event: 'checkout.provider_failed',
      order_id: order.id,
      error: 'http_error',
      status: '503',
    });
    expectNoSecrets(allLogLines().join('\n'), token);
  });

  it('502 por timeout loga sem status HTTP', async () => {
    const { post, provider } = await setup();
    provider.failWith = new PaymentProviderError('timeout');

    const res = await post();

    expect(res.status).toBe(502);
    const line = allLogLines().find((l) => l.includes('checkout.provider_failed'))!;
    expect(JSON.parse(line)).not.toHaveProperty('status');
  });

  it('500 internal_error quando falta o Access Token (configuração), sem derrubar outras rotas', async () => {
    const { post, provider, api, token } = await setup();
    provider.failWith = new Error('MERCADOPAGO_ACCESS_TOKEN is not configured');

    const res = await post();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
    const summary = await api.request('/api/orders/current', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(summary.status).toBe(200);
  });

  it('nenhum erro devolve o e-mail digitado', async () => {
    const { post, captcha } = await setup();
    captcha.result = 'rejected';

    const res = await post({ email: 'zzq.outro@example.com', captchaToken: 't' });

    expect(await res.text()).not.toContain('zzq.outro');
  });
});

describe('POST /api/orders/current/checkout: valor vem do pedido', () => {
  it.each([
    ['amountCents', { amountCents: 1 }],
    ['priceCents', { priceCents: 1 }],
    ['status', { status: 'paid' }],
  ])('corpo com %s é recusado (400) e o gateway não é chamado', async (_campo, extra) => {
    const { post, provider } = await setup();

    const res = await post({ email: EMAIL, captchaToken: 't', ...extra });

    expect(res.status).toBe(400);
    expect(provider.calls).toHaveLength(0);
  });

  it.each([1, 99, 990, 1990, 100_000])(
    'pedido de %i centavos: priceCents da resposta e valor do gateway iguais ao pedido',
    async (priceCents) => {
      const { post, provider } = await setup({ priceCents });

      const res = await post();

      expect(((await res.json()) as { priceCents: number }).priceCents).toBe(priceCents);
      expect(provider.calls[0].amountCents).toBe(priceCents);
    },
  );

  it('a resposta do checkout nunca diz paid', async () => {
    const { post } = await setup({ status: 'awaiting_payment' });

    const body = (await (await post()).json()) as { status: string };

    expect(body.status).toBe('awaiting_payment');
  });
});

describe('POST /api/orders/current/checkout: token', () => {
  it.each([
    ['Bearer vazio', 'Bearer '],
    ['outro esquema', 'Basic dXNlcjpwYXNz'],
    ['token com espaço no meio', 'Bearer abc def'],
    ['token gigante', `Bearer ${'A'.repeat(10_000)}`],
    ['token com caracteres fora do base64url', 'Bearer ../../etc/passwd'],
  ])('%s → o mesmo 404 not_found, sem captcha nem gateway', async (_caso, authorization) => {
    const { post, captcha, provider } = await setup();

    const res = await post(undefined, { authorization });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(captcha.calls).toHaveLength(0);
    expect(provider.calls).toHaveLength(0);
  });

  it('esquema "bearer" em minúsculas é aceito (RFC 9110)', async () => {
    const { post, token } = await setup();

    const res = await post(undefined, { authorization: `bearer ${token}` });

    expect(res.status).toBe(200);
  });

  it('token inexistente, pedido vencido e pedido apagado respondem exatamente igual', async () => {
    const inexistente = await setup();
    const vencido = await setup();
    vencido.clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);
    const apagado = await setup({ status: 'expired', formData: null });

    const respostas = await Promise.all([
      inexistente.post(undefined, { authorization: `Bearer ${generateToken()}` }),
      vencido.post(),
      apagado.post(),
    ]);

    const corpos = await Promise.all(respostas.map((r) => r.text()));
    expect(respostas.map((r) => r.status)).toEqual([404, 404, 404]);
    expect(new Set(corpos).size).toBe(1);
  });

  it('pedido perto de vencer (48 h - 35 min) → 404, sem gateway', async () => {
    const { post, clock, provider } = await setup();
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS - 35 * 60 * 1000);

    const res = await post();

    expect(res.status).toBe(404);
    expect(provider.calls).toHaveLength(0);
  });

  it('o token não vai para o gateway', async () => {
    const { post, provider, token } = await setup();

    await post();

    expect(JSON.stringify(provider.calls)).not.toContain(token);
  });
});

describe('POST /api/orders/current/checkout: nada pessoal no log', () => {
  type Cenario = (ctx: Awaited<ReturnType<typeof setup>>) => void;
  const cenarios: [string, Cenario, number][] = [
    ['sucesso', () => {}, 200],
    ['captcha recusado', (c) => (c.captcha.result = 'rejected'), 403],
    ['captcha indisponível', (c) => (c.captcha.result = 'unavailable'), 503],
    [
      'gateway fora',
      (c) => (c.provider.failWith = new PaymentProviderError('http_error', 500)),
      502,
    ],
    ['gateway em timeout', (c) => (c.provider.failWith = new PaymentProviderError('timeout')), 502],
    ['erro inesperado', (c) => (c.provider.failWith = new Error(`boom ${EMAIL} ${c.token}`)), 500],
    ['pedido vencido', (c) => c.clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS), 404],
  ];

  it.each(cenarios)(
    '%s: log e resposta sem e-mail, token nem formulário',
    async (_caso, arrange, status) => {
      const ctx = await setup();
      arrange(ctx);

      const res = await ctx.post();

      expect(res.status).toBe(status);
      expectNoSecrets(await res.text(), ctx.token);
      expectNoSecrets(allLogLines().join('\n'), ctx.token);
    },
  );

  it('e-mail inválido (422): o valor digitado não aparece no log', async () => {
    const { post, token } = await setup();
    const digitado = 'zzq.digitado.errado@@example.com';

    const res = await post({ email: digitado, captchaToken: 't' });

    expect(res.status).toBe(422);
    const logs = allLogLines().join('\n');
    expect(logs).not.toContain('zzq.digitado');
    expectNoSecrets(logs, token);
  });

  it('cada linha de log é JSON com level e event', async () => {
    const { post } = await setup();

    await post();

    const linhas = allLogLines();
    expect(linhas.length).toBeGreaterThan(0);
    for (const linha of linhas) {
      expect(JSON.parse(linha)).toEqual(
        expect.objectContaining({ level: expect.any(String), event: expect.any(String) }),
      );
    }
  });
});
