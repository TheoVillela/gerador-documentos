import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import { buildDeps, type Deps } from '../../../src/api/deps';
import { RATE_LIMITS, type RateLimiter } from '../../../src/api/rate-limit';
import { rateLimitBindingName } from '../../helpers/wrangler-config';
import { newDraftOrder } from '../../../src/domain/orders';
import { generateToken, hashToken } from '../../../src/domain/token';
import { templates } from '../../../src/templates';
import { FakeCaptcha, reciboFormData } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { fakeRateLimiters, type FakeRateLimiters } from '../helpers/fake-rate-limiter';
import { InMemoryFileStorage } from '../helpers/in-memory-file-storage';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../helpers/in-memory-payment-repository';

/**
 * Garantias do limite de requisições que valem para TODA rota da API, descobertas pelo
 * roteador do Hono (e não por uma lista escrita à mão): rota nova sem limitador quebra aqui.
 * IPs da faixa de documentação (RFC 5737 / RFC 3849), tokens gerados na hora: tudo fictício.
 */

const IP = '203.0.113.77';
const AGORA = new Date('2026-12-05T12:00:00.000Z');

let spies: { log: MockInstance; warn: MockInstance; error: MockInstance };

beforeEach(() => {
  spies = {
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function allLogs(): string {
  return [spies.log, spies.warn, spies.error]
    .flatMap((spy) => spy.mock.calls.map(([line]) => String(line)))
    .join('\n');
}

/**
 * Objeto-armadilha: anota qualquer leitura de propriedade (ou listagem de chaves). Se a
 * requisição barrada encostar em banco, storage, captcha, gateway, e-mail ou health, aparece.
 */
function tripwire(name: string, touched: string[]): never {
  const handler: ProxyHandler<object> = {
    get(_target, prop) {
      touched.push(`${name}.${String(prop)}`);
      throw new Error(`a requisição barrada tocou ${name}`);
    },
    ownKeys() {
      touched.push(`${name}.<keys>`);
      return [];
    },
  };
  // Proxy de um objeto vazio no lugar de cada porta: o tipo de verdade não importa aqui.
  return new Proxy({}, handler) as never;
}

function tripwireDeps(limiters: FakeRateLimiters) {
  const touched: string[] = [];
  const deps: Deps = {
    orders: tripwire('orders', touched),
    payments: tripwire('payments', touched),
    paymentProvider: tripwire('paymentProvider', touched),
    files: tripwire('files', touched),
    clock: tripwire('clock', touched),
    captcha: tripwire('captcha', touched),
    templates: tripwire('templates', touched),
    email: tripwire('email', touched),
    rateLimiters: limiters,
    healthChecks: tripwire('healthChecks', touched),
  };
  return { deps, touched };
}

/** Rotas reais da API (método + caminho), lidas do roteador; `use(...)` (ALL) fica de fora. */
function registeredRoutes(): { method: string; path: string }[] {
  const api = createApi(() => {
    throw new Error('não deveria montar deps só para listar rotas');
  });
  const unique = new Map<string, { method: string; path: string }>();
  for (const r of api.routes) {
    if (r.method === 'ALL') continue;
    // Parâmetro de rota (`:id`) vira um valor qualquer, para a requisição casar.
    const path = r.path.replace(/:[^/]+/g, 'zzq');
    unique.set(`${r.method} ${path}`, { method: r.method, path });
  }
  return [...unique.values()];
}

const ROUTES = registeredRoutes();

/** Corpo que, se lido, quebraria antes do limite: grande, não-JSON, com tipo errado. */
const HOSTILE_BODY = '{'.repeat(64 * 1024);

/** Corpo em stream que anota se alguém começou a lê-lo. */
function watchedBody() {
  let pulled = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulled = true;
        controller.enqueue(new TextEncoder().encode(HOSTILE_BODY));
        controller.close();
      },
      // Sem fila: o `pull` só roda quando alguém de fato lê (o padrão puxa um pedaço adiantado).
    },
    { highWaterMark: 0 },
  );
  return { stream, wasPulled: () => pulled };
}

/**
 * POST com corpo em stream. O Node exige `duplex: 'half'` para isso; os tipos do Workers não
 * conhecem o campo, então ele vai num objeto à parte (sem checagem de propriedade a mais).
 */
function streamPost(path: string, headers: Record<string, string>, body: ReadableStream) {
  const init: RequestInit & { duplex: 'half' } = { method: 'POST', headers, body, duplex: 'half' };
  return new Request(`http://localhost${path}`, init);
}

function blockAll(limiters: FakeRateLimiters) {
  for (const limiter of Object.values(limiters)) limiter.mode = 'block';
}

describe('rate limit: toda rota registrada da API tem limitador', () => {
  it('o roteador tem as 8 rotas conhecidas (se mudar, revise a tabela do rate-limit.test.ts)', () => {
    expect(ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(
      [
        'GET /api/health',
        'GET /api/orders/current',
        'GET /api/orders/current/data',
        'GET /api/orders/current/download',
        'GET /api/orders/current/preview',
        'POST /api/orders',
        'POST /api/orders/current/checkout',
        'POST /api/webhooks/pix',
      ].sort(),
    );
  });

  it.each(ROUTES)(
    '$method $path com todos os limitadores estourados → 429 (rota sem limitador falha aqui)',
    async ({ method, path }) => {
      const limiters = fakeRateLimiters();
      blockAll(limiters);
      const api = createApi(() => tripwireDeps(limiters).deps);

      const res = await api.request(path, {
        method,
        headers: { 'cf-connecting-ip': IP, authorization: `Bearer ${generateToken()}` },
        body: method === 'GET' ? undefined : '{}',
      });

      expect(res.status).toBe(429);
    },
  );

  it.each(ROUTES.filter((r) => r.method === 'GET'))(
    'HEAD $path também passa pelo limitador (o Hono responde HEAD com a rota GET)',
    async ({ path }) => {
      const limiters = fakeRateLimiters();
      blockAll(limiters);
      const api = createApi(() => tripwireDeps(limiters).deps);

      const res = await api.request(path, {
        method: 'HEAD',
        headers: { 'cf-connecting-ip': IP, authorization: `Bearer ${generateToken()}` },
      });

      expect(res.status).toBe(429);
    },
  );
});

describe('rate limit: o 429 sai antes de qualquer custo', () => {
  it.each(ROUTES)(
    '$method $path barrado não toca banco, storage, captcha, gateway, e-mail nem health',
    async ({ method, path }) => {
      const limiters = fakeRateLimiters();
      blockAll(limiters);
      const { deps, touched } = tripwireDeps(limiters);
      const api = createApi(() => deps);

      const res = await api.request(path, {
        method,
        headers: { 'cf-connecting-ip': IP, authorization: `Bearer ${generateToken()}` },
        body: method === 'GET' ? undefined : '{}',
      });

      expect(res.status).toBe(429);
      expect(touched).toEqual([]);
    },
  );

  it.each(ROUTES.filter((r) => r.method === 'POST'))(
    'POST $path barrado: 429 mesmo com corpo gigante, não-JSON e content-type errado (corpo nem é lido)',
    async ({ path }) => {
      const limiters = fakeRateLimiters();
      blockAll(limiters);
      const api = createApi(() => tripwireDeps(limiters).deps);
      const body = watchedBody();

      const res = await api.request(
        streamPost(
          path,
          {
            'cf-connecting-ip': IP,
            'content-type': 'text/plain',
            authorization: `Bearer ${generateToken()}`,
          },
          body.stream,
        ),
      );

      expect(res.status).toBe(429); // não 413 (bodyLimit), 415 nem 400 (JSON)
      expect(body.wasPulled()).toBe(false);
    },
  );

  it('controle do teste acima: sem estourar o limite, o mesmo corpo em stream é lido', async () => {
    const t = setup();
    const body = watchedBody();

    const res = await t.api.request(
      streamPost(
        '/api/webhooks/pix',
        { 'cf-connecting-ip': IP, 'content-type': 'application/json' },
        body.stream,
      ),
    );

    expect(res.status).toBe(413); // o bodyLimit leu e cortou
    expect(body.wasPulled()).toBe(true);
  });

  it('rota desconhecida em /api: 404 sem limitador e sem tocar em nada (custo ~zero, por isso fica sem limite)', async () => {
    const limiters = fakeRateLimiters();
    const { deps, touched } = tripwireDeps(limiters);
    const api = createApi(() => deps);

    const res = await api.request('/api/orders/zzq-nao-existe', {
      method: 'DELETE',
      headers: { 'cf-connecting-ip': IP },
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
    expect(touched).toEqual([]);
    expect(Object.values(limiters).every((l) => l.keys.length === 0)).toBe(true);
  });

  it.each([
    ['GET', '/api/webhooks/pix'],
    ['POST', '/api/health'],
    ['PUT', '/api/orders'],
    ['GET', '/api/orders/'],
    ['GET', '/api/Health'],
  ])('%s %s (método ou caminho que não casa) → 404 sem tocar em nada', async (method, path) => {
    const limiters = fakeRateLimiters();
    const { deps, touched } = tripwireDeps(limiters);
    const api = createApi(() => deps);

    const res = await api.request(path, { method, body: method === 'GET' ? undefined : '{}' });

    expect(res.status).toBe(404);
    expect(touched).toEqual([]);
  });
});

/**
 * Env falso do Worker para o `buildDeps` de verdade: D1, R2 e `fetch` anotam qualquer chamada
 * de método; os bindings de rate limit dizem "estourou".
 */
function tripwireEnv(limitSuccess: boolean) {
  const calls: string[] = [];
  const recorder = (name: string) =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          // Só chamadas contam: o Drizzle pode olhar propriedades ao montar o cliente.
          return () => {
            calls.push(`${name}.${String(prop)}()`);
            throw new Error(`a requisição barrada chamou ${name}.${String(prop)}`);
          };
        },
      },
    );
  const env: Record<string, unknown> = {
    DB: recorder('DB'),
    FILES: recorder('FILES'),
    ENVIRONMENT: 'production',
    TURNSTILE_SECRET_KEY: '0x4AAAAAAAzzqFicticioNaoEReal000000',
    TURNSTILE_ALLOWED_HOSTNAMES: 'docgen.test',
    MERCADOPAGO_ACCESS_TOKEN: 'APP_USR-0000000000000000-000000-zzqficticio',
    MERCADOPAGO_WEBHOOK_SECRET: 'segredo-ficticio-zzq',
  };
  for (const name of Object.keys(RATE_LIMITS) as (keyof typeof RATE_LIMITS)[]) {
    env[rateLimitBindingName(name)] = {
      limit: async () => ({ success: limitSuccess }),
    };
  }
  const fetchSpy = vi.fn(async () => {
    calls.push('fetch()');
    throw new Error('a requisição barrada foi à rede');
  });
  vi.stubGlobal('fetch', fetchSpy);
  // O Env real tem dezenas de bindings tipados; aqui só os que o buildDeps lê.
  return { env: env as unknown as Env, calls };
}

describe('rate limit com o buildDeps de verdade (composição real, bindings falsos)', () => {
  it.each(ROUTES)(
    '$method $path estourado: nenhuma chamada ao D1, ao R2 nem à rede',
    async ({ method, path }) => {
      const { env, calls } = tripwireEnv(false);
      const api = createApi(buildDeps);

      const res = await api.request(
        path,
        {
          method,
          headers: {
            'cf-connecting-ip': IP,
            'content-type': 'application/json',
            authorization: `Bearer ${generateToken()}`,
          },
          body: method === 'GET' ? undefined : '{}',
        },
        env,
      );

      expect(res.status).toBe(429);
      expect(calls).toEqual([]);
    },
  );

  it('binding de rate limit ausente no wrangler (config errada): a requisição passa e loga error', async () => {
    const { env } = tripwireEnv(true);
    const semBinding = { ...env, RATE_LIMIT_HEALTH_IP: undefined } as unknown as Env;
    const api = createApi(buildDeps);

    const res = await api.request(
      '/api/health',
      { headers: { 'cf-connecting-ip': IP } },
      semBinding,
    );

    // O health em si falha (o D1 falso lança), mas não é 429: o limitador deixou passar.
    expect(res.status).toBe(503);
    const errors = spies.error.mock.calls.map(([l]) => JSON.parse(String(l)));
    expect(errors).toContainEqual({
      level: 'error',
      event: 'rate_limit.limiter_failed',
      component: 'health_ip',
      error: 'TypeError',
    });
  });
});

function setup() {
  const orders = new InMemoryOrderRepository();
  const limiters = fakeRateLimiters();
  const deps: Deps = {
    orders,
    payments: new InMemoryPaymentRepository(orders),
    paymentProvider: new FakePaymentProvider(),
    files: new InMemoryFileStorage(),
    clock: new FakeClock(AGORA),
    captcha: new FakeCaptcha('ok'),
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: limiters,
    healthChecks: { db: async () => {} },
  };
  return { api: createApi(() => deps), limiters, orders };
}

async function seedPaidOrderWithTwoTokens(orders: InMemoryOrderRepository) {
  const tabToken = generateToken();
  const emailToken = generateToken();
  const order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(tabToken),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: AGORA,
    }),
    status: 'paid' as const,
  };
  orders.seed(order);
  await orders.setEmailTokenHash(order.id, await hashToken(emailToken));
  return { tabToken, emailToken };
}

const readOrder = (api: ReturnType<typeof setup>['api'], authorization: string, ip = IP) =>
  api.request('/api/orders/current', {
    headers: { 'cf-connecting-ip': ip, authorization },
  });

describe('rate limit: chaves', () => {
  it('token da aba e token do e-mail abrem o MESMO pedido, mas caem em baldes diferentes (orçamento por pedido em dobro)', async () => {
    const t = setup();
    const { tabToken, emailToken } = await seedPaidOrderWithTwoTokens(t.orders);

    const viaTab = await readOrder(t.api, `Bearer ${tabToken}`);
    const viaEmail = await readOrder(t.api, `Bearer ${emailToken}`);

    expect(viaTab.status).toBe(200);
    expect(viaEmail.status).toBe(200);
    const [tabKey, emailKey] = t.limiters.order_read_token.keys;
    expect(tabKey).not.toBe(emailKey);
  });

  it('tokens bem formados mas inventados: cada um ganha um balde novo; só o limite por IP segura quem troca de token', async () => {
    const t = setup();

    for (let i = 0; i < 5; i++) await readOrder(t.api, `Bearer ${generateToken()}`);

    expect(new Set(t.limiters.order_read_token.keys).size).toBe(5);
    expect(new Set(t.limiters.order_read_ip.keys)).toEqual(new Set([`ip:${IP}`]));
  });

  /**
   * O limitador e a rota leem o token do mesmo jeito: se a rota reconhece o pedido, o
   * limitador de token foi consultado; se não reconhece, não foi (e a rota responde 404).
   */
  it.each([
    { header: (t: string) => `Bearer ${t}`, recognized: true },
    { header: (t: string) => `bearer ${t}`, recognized: true },
    { header: (t: string) => `BEARER ${t}`, recognized: true },
    { header: (t: string) => `Bearer ${t}   `, recognized: true }, // o fetch apara as pontas
    { header: (t: string) => `Bearer  ${t}`, recognized: false },
    { header: (t: string) => `Bearer\t${t}`, recognized: false },
    { header: (t: string) => `Basic ${t}`, recognized: false },
    { header: (t: string) => t, recognized: false },
    { header: (t: string) => `Bearer ${t} extra`, recognized: false },
    { header: (t: string) => `Bearer ${t}x`, recognized: false },
    { header: (t: string) => `Bearer ${t.slice(0, 42)}`, recognized: false },
  ])(
    'Authorization "$header": rota e limitador concordam (reconhecido = $recognized)',
    async ({ header, recognized }) => {
      const t = setup();
      const { tabToken } = await seedPaidOrderWithTwoTokens(t.orders);

      const res = await readOrder(t.api, header(tabToken));

      expect(res.status).toBe(recognized ? 200 : 404);
      expect(t.limiters.order_read_token.keys.length).toBe(recognized ? 1 : 0);
      expect(t.limiters.order_read_ip.keys).toEqual([`ip:${IP}`]);
    },
  );

  it.each(ROUTES)(
    '$method $path: nenhuma chave de limitador contém o token cru nem o hash inteiro',
    async ({ method, path }) => {
      const t = setup();
      const token = generateToken();
      const hash = await hashToken(token);

      await t.api.request(path, {
        method,
        headers: {
          'cf-connecting-ip': IP,
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: method === 'GET' ? undefined : '{}',
      });

      const keys = Object.values(t.limiters).flatMap((l) => l.keys);
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        expect(key).not.toContain(token);
        expect(key).not.toContain(hash);
        expect(key).toMatch(/^(ip:|token:[0-9a-f]{32}$)/);
      }
    },
  );

  it('RISCO (fora da Cloudflare): sem cf-connecting-ip, pessoas diferentes dividem o balde ip:unknown', async () => {
    const t = setup();
    // Limitador que conta de verdade: 2 por chave.
    const perKey = new Map<string, number>();
    const counting: RateLimiter = {
      async limit(key) {
        perKey.set(key, (perKey.get(key) ?? 0) + 1);
        return (perKey.get(key) ?? 0) <= 2;
      },
    };
    t.limiters.health_ip.limit = counting.limit;

    const pessoaA1 = await t.api.request('/api/health');
    const pessoaA2 = await t.api.request('/api/health');
    const pessoaB = await t.api.request('/api/health');

    expect([pessoaA1.status, pessoaA2.status]).toEqual([200, 200]);
    expect(pessoaB.status).toBe(429); // B nunca chamou, mas paga pelo A
  });

  /**
   * Um provedor entrega um /64 (2^64 endereços) para cada cliente: com a chave no /128, quem
   * troca o sufixo ganharia um balde novo a cada requisição. A chave agrupa IPv6 pelo /64.
   */
  it('IPv6 do mesmo /64 caem no mesmo balde', async () => {
    const t = setup();

    await t.api.request('/api/health', { headers: { 'cf-connecting-ip': '2001:db8:1:2::1' } });
    await t.api.request('/api/health', {
      headers: { 'cf-connecting-ip': '2001:db8:1:2:ffff:ffff:ffff:ffff' },
    });

    const [first, second] = t.limiters.health_ip.keys;
    expect(first).toBe(second);
  });
});

describe('rate limit: fail-open em todas as formas de falha', () => {
  it('limitador que lança de forma síncrona (não é async): a requisição passa e loga error', async () => {
    const t = setup();
    t.limiters.health_ip.limit = () => {
      throw new RangeError('quebrou sincrono');
    };

    const res = await t.api.request('/api/health', { headers: { 'cf-connecting-ip': IP } });

    expect(res.status).toBe(200);
    expect(spies.error.mock.calls.map(([l]) => JSON.parse(String(l)))).toEqual([
      {
        level: 'error',
        event: 'rate_limit.limiter_failed',
        component: 'health_ip',
        error: 'RangeError',
      },
    ]);
  });

  it('limitador que rejeita com algo que não é Error: passa, e o log diz "unknown" (sem a mensagem)', async () => {
    const t = setup();
    t.limiters.health_ip.limit = () => Promise.reject(`zzq-${IP}`);

    const res = await t.api.request('/api/health', { headers: { 'cf-connecting-ip': IP } });

    expect(res.status).toBe(200);
    expect(spies.error.mock.calls.map(([l]) => JSON.parse(String(l)))).toEqual([
      {
        level: 'error',
        event: 'rate_limit.limiter_failed',
        component: 'health_ip',
        error: 'unknown',
      },
    ]);
    expect(allLogs()).not.toContain(IP);
  });

  it('os dois limitadores da rota caem: passa, com um log error para cada', async () => {
    const t = setup();
    t.limiters.checkout_ip.mode = 'fail';
    t.limiters.checkout_token.mode = 'fail';

    const res = await t.api.request('/api/orders/current/checkout', {
      method: 'POST',
      headers: {
        'cf-connecting-ip': IP,
        'content-type': 'application/json',
        authorization: `Bearer ${generateToken()}`,
      },
      body: '{}',
    });

    expect(res.status).not.toBe(429);
    const components = spies.error.mock.calls
      .map(([l]) => JSON.parse(String(l)) as { event: string; component: string })
      .filter((l) => l.event === 'rate_limit.limiter_failed')
      .map((l) => l.component)
      .sort();
    expect(components).toEqual(['checkout_ip', 'checkout_token']);
  });

  it('o de IP estoura e o de token cai: nega (a ordem dos limitadores não importa)', async () => {
    const t = setup();
    t.limiters.order_pdf_ip.mode = 'block';
    t.limiters.order_pdf_token.mode = 'fail';

    const res = await t.api.request('/api/orders/current/preview', {
      headers: { 'cf-connecting-ip': IP, authorization: `Bearer ${generateToken()}` },
    });

    expect(res.status).toBe(429);
  });

  it('limitador de token cai: o log error não traz token, hash nem IP', async () => {
    const t = setup();
    const token = generateToken();
    t.limiters.order_read_token.mode = 'fail';

    await readOrder(t.api, `Bearer ${token}`);

    const logs = allLogs();
    expect(logs).toContain('rate_limit.limiter_failed');
    expect(logs).not.toContain(token);
    expect(logs).not.toContain((await hashToken(token)).slice(0, 32));
    expect(logs).not.toContain(IP);
  });
});

describe('rate limit: resposta 429', () => {
  it.each(ROUTES)(
    '$method $path: 429 com todos os cabeçalhos de segurança da API',
    async ({ method, path }) => {
      const t = setup();
      blockAll(t.limiters);

      const res = await t.api.request(path, {
        method,
        headers: { 'cf-connecting-ip': IP, authorization: `Bearer ${generateToken()}` },
        body: method === 'GET' ? undefined : '{}',
      });

      expect(res.status).toBe(429);
      expect(res.headers.get('content-type')).toMatch(/^application\/json/);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toBe(
        "default-src 'none'; frame-ancestors 'none'",
      );
      expect(res.headers.get('permissions-policy')).toContain('camera=()');
      expect(res.headers.get('strict-transport-security')).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(res.headers.get('cache-control')).toBe('no-store');
    },
  );

  it('webhook barrado responde 429 (não 2xx): o Mercado Pago entende como "não entregue" e reenvia', async () => {
    const t = setup();
    t.limiters.webhook_ip.mode = 'block';

    const res = await t.api.request('/api/webhooks/pix?data.id=ORD01JZZQ&type=order', {
      method: 'POST',
      headers: { 'cf-connecting-ip': IP, 'content-type': 'application/json' },
      body: '{"type":"order"}',
    });

    expect(res.status).toBe(429);
    expect(res.status >= 200 && res.status < 300).toBe(false);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
  });
});
