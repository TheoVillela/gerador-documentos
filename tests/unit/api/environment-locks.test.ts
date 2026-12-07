import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import { buildDeps, type Deps } from '../../../src/api/deps';
import { newDraftOrder } from '../../../src/domain/orders';
import type { Payment } from '../../../src/domain/payments/payment';
import type { CaptchaVerifier } from '../../../src/domain/ports';
import { generateToken, hashToken } from '../../../src/domain/token';
import type { AppEnvironment } from '../../../src/infra/environment';
import { MercadoPagoProvider } from '../../../src/infra/payments/mercadopago';
import { buildManifest } from '../../../src/infra/payments/mercadopago-webhook';
import { TURNSTILE_TEST_SECRET_KEYS, TurnstileVerifier } from '../../../src/infra/turnstile';
import { templates } from '../../../src/templates';
import { FakeCaptcha, reciboFormData } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';
import { InMemoryFileStorage } from '../helpers/in-memory-file-storage';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../helpers/in-memory-payment-repository';

/**
 * Travas de ambiente de ponta a ponta: a var `ENVIRONMENT` passando pelo `buildDeps` de
 * verdade e as rotas recusando credencial de teste em produção SEM ir à rede.
 * Segredos, tokens e ids: todos fictícios.
 */

const TURNSTILE_TEST_SECRET = '1x0000000000000000000000000000000AA';
const TURNSTILE_REAL_SECRET = '0x4AAAAAAAzzqFicticioNaoEReal000000';
const MP_TEST_TOKEN = 'TEST-0000000000000000-000000-zzqtokenficticio';
const WEBHOOK_SECRET = 'segredo-ficticio-do-webhook-zzq';
const REF = 'ORD01JFICTICIOAMBIENTE001';
const REQUEST_ID = 'b1c2d3e4-0000-4000-8000-zzqrequestid';
const AGORA = new Date('2026-12-05T12:00:00.000Z');
const TS = String(Math.floor(AGORA.getTime() / 1000));

/** Resposta de verificação que a chave secreta de teste da Cloudflare devolve. */
const TESTING_KEY_RESULT = {
  success: true,
  hostname: 'example.com',
  metadata: { result_with_testing_key: true },
};

let spies: { log: MockInstance; warn: MockInstance; error: MockInstance };
let networkCalls: string[];

beforeEach(() => {
  spies = {
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  };
  networkCalls = [];
  // Rede falsa: anota a URL e responde como a Cloudflare responde à chave de teste.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      networkCalls.push(String(input));
      return new Response(JSON.stringify(TESTING_KEY_RESULT), {
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function errorEvents(): Record<string, unknown>[] {
  return spies.error.mock.calls.map(([line]) => JSON.parse(String(line)));
}

/** Env mínimo do Worker para o `buildDeps` (bindings não usados aqui ficam de fora). */
function env(vars: Record<string, string | undefined>): Env {
  // O Env real tem dezenas de bindings tipados; aqui só as vars que as travas leem.
  return {
    TURNSTILE_ALLOWED_HOSTNAMES: 'example.com',
    MERCADOPAGO_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...vars,
  } as unknown as Env;
}

const PRODUCTION_LIKE = [
  undefined,
  '',
  '   ',
  'PRODUCTION',
  ' production ',
  'prod',
  'produção',
  'stage',
  'dev',
  'test',
];
const RELAXED = ['staging', 'STAGING', ' Staging ', 'development', 'Development'];

describe('ENVIRONMENT pelo buildDeps de verdade: Turnstile', () => {
  it.each(PRODUCTION_LIKE)(
    'ENVIRONMENT=%j conta como produção: chave de teste do Turnstile recusada sem ir à rede',
    async (value) => {
      const deps = buildDeps(
        env({ ENVIRONMENT: value, TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET }),
      );

      await expect(deps.captcha.verify('zzq-token', null, 'create_order')).rejects.toThrow(
        'test key',
      );
      expect(networkCalls).toEqual([]);
    },
  );

  it.each(RELAXED)('ENVIRONMENT=%j aceita a chave e a resposta de teste', async (value) => {
    const deps = buildDeps(
      env({ ENVIRONMENT: value, TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET }),
    );

    expect(await deps.captcha.verify('zzq-token', null, 'create_order')).toBe('ok');
    expect(networkCalls).toHaveLength(1);
  });

  it('produção com chave real: a resposta marcada result_with_testing_key é recusada', async () => {
    const deps = buildDeps(
      env({ ENVIRONMENT: 'production', TURNSTILE_SECRET_KEY: TURNSTILE_REAL_SECRET }),
    );

    expect(await deps.captcha.verify('zzq-token', null, 'create_order')).toBe('rejected');
    expect(errorEvents()).toContainEqual({
      level: 'error',
      event: 'captcha.rejected',
      error: 'testing_key_result',
    });
  });

  it('a lista de chaves de teste tem exatamente as 3 chaves públicas da Cloudflare', () => {
    expect([...TURNSTILE_TEST_SECRET_KEYS].sort()).toEqual([
      '1x0000000000000000000000000000000AA',
      '2x0000000000000000000000000000000AA',
      '3x0000000000000000000000000000000AA',
    ]);
  });
});

describe('ENVIRONMENT pelo buildDeps de verdade: Mercado Pago', () => {
  const chargeInput = {
    orderId: 'pedido-zzq',
    amountCents: 990,
    description: 'DocGen - Recibo',
    idempotencyKey: 'pedido-zzq:0',
    payerEmail: 'zzq.ficticio@example.com',
    expiresInMinutes: 30,
  };

  it.each(PRODUCTION_LIKE)(
    'ENVIRONMENT=%j conta como produção: token TEST- recusado no checkout e no webhook, sem rede',
    async (value) => {
      const deps = buildDeps(env({ ENVIRONMENT: value, MERCADOPAGO_ACCESS_TOKEN: MP_TEST_TOKEN }));

      await expect(deps.paymentProvider.createPixCharge(chargeInput)).rejects.toThrow(
        'test credential',
      );
      await expect(deps.paymentProvider.getCharge(REF)).rejects.toThrow('test credential');
      expect(networkCalls).toEqual([]);
    },
  );

  it.each(RELAXED)('ENVIRONMENT=%j deixa o token TEST- ir à API (sandbox)', async (value) => {
    const deps = buildDeps(env({ ENVIRONMENT: value, MERCADOPAGO_ACCESS_TOKEN: MP_TEST_TOKEN }));

    // A resposta falsa não é uma order válida: só importa que a chamada saiu.
    await deps.paymentProvider.getCharge(REF).catch(() => {});

    expect(networkCalls).toHaveLength(1);
    expect(networkCalls[0]).toContain('api.mercadopago.com');
  });

  const MP_APP_USR_TOKEN = 'APP_USR-0000000000000000-000000-zzqtokenficticio';

  it.each(PRODUCTION_LIKE)(
    'ENVIRONMENT=%j conta como produção: nome de teste do pagador (APRO) recusado no checkout, sem rede',
    async (value) => {
      const deps = buildDeps(
        env({
          ENVIRONMENT: value,
          MERCADOPAGO_ACCESS_TOKEN: MP_APP_USR_TOKEN,
          MERCADOPAGO_TEST_PAYER_FIRST_NAME: 'APRO',
        }),
      );

      await expect(deps.paymentProvider.createPixCharge(chargeInput)).rejects.toThrow(
        'in production',
      );
      expect(networkCalls).toEqual([]);
    },
  );

  it.each(RELAXED)('ENVIRONMENT=%j leva o APRO ao checkout (sandbox)', async (value) => {
    const deps = buildDeps(
      env({
        ENVIRONMENT: value,
        MERCADOPAGO_ACCESS_TOKEN: MP_APP_USR_TOKEN,
        MERCADOPAGO_TEST_PAYER_FIRST_NAME: 'APRO',
      }),
    );

    // A resposta falsa não é uma order válida: só importa que a chamada saiu.
    await deps.paymentProvider.createPixCharge(chargeInput).catch(() => {});

    expect(networkCalls).toHaveLength(1);
    expect(networkCalls[0]).toContain('api.mercadopago.com/v1/orders');
  });
});

/** Pedido com cobrança pendente, para as rotas que tocam o gateway. */
async function setupApi(opts: { environment: AppEnvironment; captcha?: CaptchaVerifier }) {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository(orders);
  const token = generateToken();
  const order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(token),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: AGORA,
    }),
    status: 'awaiting_payment' as const,
  };
  orders.seed(order);
  const deps: Deps = {
    orders,
    payments,
    paymentProvider: new MercadoPagoProvider({
      environment: opts.environment,
      accessToken: MP_TEST_TOKEN,
      webhookSecret: WEBHOOK_SECRET,
      now: () => AGORA,
    }),
    files: new InMemoryFileStorage(),
    clock: new FakeClock(AGORA),
    captcha: opts.captcha ?? new FakeCaptcha('ok'),
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  return { api: createApi(() => deps), orders, payments, order, token };
}

function signedWebhook(api: ReturnType<typeof createApi>) {
  const signature = createHmac('sha256', WEBHOOK_SECRET)
    .update(buildManifest(REF, REQUEST_ID, TS))
    .digest('hex');
  return api.request(`/api/webhooks/pix?data.id=${REF}&type=order`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-signature': `ts=${TS},v1=${signature}`,
      'x-request-id': REQUEST_ID,
    },
    body: JSON.stringify({ type: 'order', action: 'order.processed', data: { id: REF } }),
  });
}

describe('rotas em produção com credencial de teste', () => {
  it('checkout com token TEST-: 500 internal_error, nenhuma chamada ao gateway, nenhuma cobrança gravada', async () => {
    const t = await setupApi({ environment: 'production' });

    const res = await t.api.request('/api/orders/current/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${t.token}` },
      body: JSON.stringify({ email: 'zzq.ficticio@example.com', captchaToken: 'zzq' }),
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
    expect(networkCalls).toEqual([]);
    expect(await t.payments.listByOrderId(t.order.id)).toEqual([]);
    expect(errorEvents()).toContainEqual({
      level: 'error',
      event: 'config.test_credential',
      component: 'mercadopago',
      error: 'test_access_token',
    });
  });

  it('checkout com a chave de teste do Turnstile: 500 antes do gateway, nenhuma cobrança gravada', async () => {
    const t = await setupApi({
      environment: 'production',
      captcha: new TurnstileVerifier({
        environment: 'production',
        secretKey: TURNSTILE_TEST_SECRET,
        allowedHostnames: ['example.com'],
      }),
    });

    const res = await t.api.request('/api/orders/current/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${t.token}` },
      body: JSON.stringify({ email: 'zzq.ficticio@example.com', captchaToken: 'zzq' }),
    });

    expect(res.status).toBe(500);
    expect(networkCalls).toEqual([]);
    expect(await t.payments.listByOrderId(t.order.id)).toEqual([]);
  });

  it('criação de pedido com a chave de teste do Turnstile: 500, nenhum pedido gravado, sem rede', async () => {
    const t = await setupApi({
      environment: 'production',
      captcha: new TurnstileVerifier({
        environment: 'production',
        secretKey: TURNSTILE_TEST_SECRET,
        allowedHostnames: ['example.com'],
      }),
    });
    const create = vi.spyOn(t.orders, 'create');

    const res = await t.api.request('/api/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        templateId: 'recibo',
        formData: reciboFormData(),
        captchaToken: 'zzq',
      }),
    });

    expect(res.status).toBe(500);
    expect(create).not.toHaveBeenCalled();
    expect(networkCalls).toEqual([]);
  });

  it('webhook assinado com token TEST-: 500 (o gateway reenvia), sem rede, pagamento continua pendente', async () => {
    const t = await setupApi({ environment: 'production' });
    const payment: Payment = {
      id: crypto.randomUUID(),
      orderId: t.order.id,
      provider: 'mercadopago',
      providerRef: REF,
      method: 'pix',
      amountCents: 990,
      status: 'pending',
      createdAt: AGORA,
      paidAt: null,
      pixCopyPaste: '00020126BRCODEFICTICIO6304ABCD',
      pixQrPngBase64: null,
      pixExpiresAt: new Date(AGORA.getTime() + 30 * 60 * 1000),
    };
    t.payments.seed(payment);

    const res = await signedWebhook(t.api);

    expect(res.status).toBe(500);
    expect(networkCalls).toEqual([]);
    expect((await t.payments.findByProviderRef(REF))?.status).toBe('pending');
    expect((await t.orders.findById(t.order.id))?.status).toBe('awaiting_payment');
  });

  it('webhook assinado com token TEST- e cobrança desconhecida: 500 também, sem rede', async () => {
    const t = await setupApi({ environment: 'production' });

    const res = await signedWebhook(t.api);

    expect(res.status).toBe(500);
    expect(networkCalls).toEqual([]);
  });

  it('staging com token TEST-: o webhook consulta o gateway (sandbox)', async () => {
    const t = await setupApi({ environment: 'staging' });

    await signedWebhook(t.api);

    expect(networkCalls.some((u) => u.includes(`/v1/orders/${REF}`))).toBe(true);
  });
});
