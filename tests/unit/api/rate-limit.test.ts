import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import {
  ipRateLimitKey,
  RATE_LIMIT_PERIOD_SECONDS,
  RATE_LIMITER_TIMEOUT_MS,
  RATE_LIMITS,
  type RateLimitName,
} from '../../../src/api/rate-limit';
import { generateToken, hashToken } from '../../../src/domain/token';
import { templates } from '../../../src/templates';
import { FakeCaptcha } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { fakeRateLimiters, type FakeRateLimiters } from '../helpers/fake-rate-limiter';
import { InMemoryFileStorage } from '../helpers/in-memory-file-storage';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../helpers/in-memory-payment-repository';

const IP = '203.0.113.77'; // faixa de documentação (RFC 5737), fictício

function setup() {
  const orders = new InMemoryOrderRepository();
  const limiters = fakeRateLimiters();
  const captcha = new FakeCaptcha('ok');
  let healthCalls = 0;
  const deps: Deps = {
    orders,
    payments: new InMemoryPaymentRepository(orders),
    paymentProvider: new FakePaymentProvider(),
    files: new InMemoryFileStorage(),
    clock: new FakeClock('2026-12-05T12:00:00.000Z'),
    captcha,
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: limiters,
    healthChecks: {
      db: async () => {
        healthCalls++;
      },
    },
  };
  const api = createApi(() => deps);
  return { api, limiters, captcha, orders, healthCalls: () => healthCalls };
}

interface Route {
  method: 'GET' | 'POST';
  path: string;
  limiters: RateLimitName[];
}

/** A tabela do plano: cada rota, os limitadores que ela passa. */
const ROUTES: Route[] = [
  { method: 'POST', path: '/api/orders', limiters: ['create_order_ip'] },
  {
    method: 'GET',
    path: '/api/orders/current',
    limiters: ['order_read_ip', 'order_read_token'],
  },
  {
    method: 'GET',
    path: '/api/orders/current/preview',
    limiters: ['order_pdf_ip', 'order_pdf_token'],
  },
  {
    method: 'GET',
    path: '/api/orders/current/download',
    limiters: ['order_pdf_ip', 'order_pdf_token'],
  },
  {
    method: 'POST',
    path: '/api/orders/current/checkout',
    limiters: ['checkout_ip', 'checkout_token'],
  },
  { method: 'POST', path: '/api/webhooks/pix', limiters: ['webhook_ip'] },
  { method: 'GET', path: '/api/health', limiters: ['health_ip'] },
  // No fim: os testes abaixo usam as posições anteriores (ROUTES[0] a ROUTES[6]).
  {
    method: 'GET',
    path: '/api/orders/current/data',
    limiters: ['order_read_ip', 'order_read_token'],
  },
];

function call(
  api: ReturnType<typeof setup>['api'],
  route: Route,
  opts: { token?: string; ip?: string | null } = {},
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.ip !== null) headers['cf-connecting-ip'] = opts.ip ?? IP;
  if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
  return api.request(route.path, {
    method: route.method,
    headers,
    body: route.method === 'POST' ? JSON.stringify({}) : undefined,
  });
}

/** Nomes dos limitadores que receberam alguma chave. */
function calledLimiters(limiters: FakeRateLimiters): string[] {
  return Object.entries(limiters)
    .filter(([, limiter]) => limiter.keys.length > 0)
    .map(([name]) => name)
    .sort();
}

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
});

/** Todas as linhas de log de todos os níveis, como texto. */
function allLogs(): string {
  return [spies.log, spies.warn, spies.error]
    .flatMap((spy) => spy.mock.calls.map(([line]) => String(line)))
    .join('\n');
}

function logsOf(spy: MockInstance): Record<string, unknown>[] {
  return spy.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
}

describe('rate limit: cada rota no grupo certo, com as chaves certas', () => {
  it.each(ROUTES)('$method $path → $limiters', async (route) => {
    const t = setup();
    const token = generateToken();

    await call(t.api, route, { token });

    expect(calledLimiters(t.limiters)).toEqual([...route.limiters].sort());
    const tokenKey = `token:${(await hashToken(token)).slice(0, 32)}`;
    for (const name of route.limiters) {
      const expected = RATE_LIMITS[name] === 'ip' ? `ip:${IP}` : tokenKey;
      expect(t.limiters[name].keys).toEqual([expected]);
    }
  });

  it('a chave do token é um prefixo do hash, nunca o token nem o hash inteiro', async () => {
    const t = setup();
    const token = generateToken();
    const hash = await hashToken(token);

    await call(t.api, ROUTES[2], { token });

    const [key] = t.limiters.order_pdf_token.keys;
    expect(key).not.toContain(token);
    expect(key).not.toContain(hash);
    expect(key).toBe(`token:${hash.slice(0, 32)}`);
  });

  it.each(['', 'curto', 'x'.repeat(43) + '!'])(
    'token ausente ou mal formado (%j): só o limitador de IP é consultado',
    async (token) => {
      const t = setup();

      await call(t.api, ROUTES[1], { token: token || undefined });

      expect(t.limiters.order_read_token.keys).toEqual([]);
      expect(t.limiters.order_read_ip.keys).toEqual([`ip:${IP}`]);
    },
  );

  it('sem cf-connecting-ip (fora da Cloudflare): chave ip:unknown', async () => {
    const t = setup();

    await call(t.api, ROUTES[0], { ip: null });

    expect(t.limiters.create_order_ip.keys).toEqual(['ip:unknown']);
  });

  it('o IP vem só do cf-connecting-ip (x-forwarded-for é ignorado)', async () => {
    const t = setup();

    await t.api.request('/api/health', {
      headers: { 'cf-connecting-ip': IP, 'x-forwarded-for': '198.51.100.1' },
    });

    expect(t.limiters.health_ip.keys).toEqual([`ip:${IP}`]);
  });

  it('rota desconhecida não passa por limitador', async () => {
    const t = setup();

    const res = await t.api.request('/api/nao-existe');

    expect(res.status).toBe(404);
    expect(calledLimiters(t.limiters)).toEqual([]);
  });
});

describe('rate limit: estourou', () => {
  it.each(ROUTES)('$method $path → 429 rate_limited, Retry-After, no-store', async (route) => {
    const t = setup();
    for (const name of route.limiters) t.limiters[name].mode = 'block';

    const res = await call(t.api, route, { token: generateToken() });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate_limited' });
    expect(res.headers.get('retry-after')).toBe(String(RATE_LIMIT_PERIOD_SECONDS));
    expect(res.headers.get('cache-control')).toBe('no-store');
    // Os cabeçalhos de segurança da API valem também no 429.
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('strict-transport-security')).toContain('max-age=31536000');
  });

  it('só o limite do token estourou (IP folgado): 429 também', async () => {
    const t = setup();
    t.limiters.checkout_token.mode = 'block';

    const res = await call(t.api, ROUTES[4], { token: generateToken() });

    expect(res.status).toBe(429);
  });

  it('a rota barrada não roda: nada gravado, captcha e health não chamados', async () => {
    const t = setup();
    t.limiters.create_order_ip.mode = 'block';
    t.limiters.health_ip.mode = 'block';

    await call(t.api, ROUTES[0]);
    await call(t.api, ROUTES[6]);

    expect(t.captcha.calls).toEqual([]);
    expect(t.healthCalls()).toBe(0);
  });

  it('log warn rate_limit.hit só com o nome do limitador (sem IP, token nem hash)', async () => {
    const t = setup();
    const token = generateToken();
    t.limiters.order_pdf_token.mode = 'block';

    await call(t.api, ROUTES[2], { token });

    expect(logsOf(spies.warn)).toEqual([
      { level: 'warn', event: 'rate_limit.hit', component: 'order_pdf_token' },
    ]);
    const logs = allLogs();
    expect(logs).not.toContain(IP);
    expect(logs).not.toContain(token);
    expect(logs).not.toContain((await hashToken(token)).slice(0, 32));
  });
});

describe('rate limit: limitador fora do ar (fail-open)', () => {
  it.each(ROUTES)('$method $path → a requisição passa', async (route) => {
    const t = setup();
    for (const name of route.limiters) t.limiters[name].mode = 'fail';

    const res = await call(t.api, route, { token: generateToken() });

    expect(res.status).not.toBe(429);
  });

  it('health segue respondendo 200 e loga error rate_limit.limiter_failed sem IP', async () => {
    const t = setup();
    t.limiters.health_ip.mode = 'fail';

    const res = await call(t.api, ROUTES[6]);

    expect(res.status).toBe(200);
    expect(t.healthCalls()).toBe(1);
    expect(logsOf(spies.error)).toEqual([
      {
        level: 'error',
        event: 'rate_limit.limiter_failed',
        component: 'health_ip',
        error: 'TypeError',
      },
    ]);
    expect(allLogs()).not.toContain(IP);
  });

  it('um limitador cai e o outro estoura: vale o que estourou (429)', async () => {
    const t = setup();
    t.limiters.order_read_ip.mode = 'fail';
    t.limiters.order_read_token.mode = 'block';

    const res = await call(t.api, ROUTES[1], { token: generateToken() });

    expect(res.status).toBe(429);
  });
});

describe('ipRateLimitKey: IPv4 inteiro, IPv6 por /64', () => {
  it.each([
    ['203.0.113.77', 'ip:203.0.113.77'],
    [undefined, 'ip:unknown'],
    ['', 'ip:unknown'],
    ['2001:db8:1:2::1', 'ip:2001:db8:1:2::/64'],
    ['::ffff:203.0.113.77', 'ip:203.0.113.77'],
    ['::FFFF:CB00:714D', 'ip:203.0.113.77'],
    ['::1', 'ip:0:0:0:0::/64'],
  ])('%j → %s', (ip, key) => {
    expect(ipRateLimitKey(ip)).toBe(key);
  });

  it('mesmo /64 → mesma chave (o sufixo não muda o balde)', () => {
    const keys = [
      '2001:db8:1:2::1',
      '2001:db8:1:2:ffff:ffff:ffff:ffff',
      '2001:db8:1:2:a:b:c:d',
      '2001:db8:1:2:0:0:0:1%eth0',
    ].map(ipRateLimitKey);
    expect(new Set(keys).size).toBe(1);
  });

  it('/64 diferentes → chaves diferentes', () => {
    expect(ipRateLimitKey('2001:db8:1:2::1')).not.toBe(ipRateLimitKey('2001:db8:1:3::1'));
    expect(ipRateLimitKey('2001:db8:1:2::1')).not.toBe(ipRateLimitKey('2001:db9:1:2::1'));
  });

  it('formas equivalentes (comprimida, expandida, zeros à esquerda, maiúsculas) → mesma chave', () => {
    const keys = [
      '2001:db8:0:0::1',
      '2001:DB8::1',
      '2001:0db8:0000:0000:0000:0000:0000:0001',
      '2001:db8:0:0:0:0:0:1',
    ].map(ipRateLimitKey);
    expect(new Set(keys)).toEqual(new Set(['ip:2001:db8:0:0::/64']));
  });

  it('texto que não é IPv6 válido não quebra: vira chave como está', () => {
    expect(ipRateLimitKey('1:2:3:4:5:6:7:8:9')).toBe('ip:1:2:3:4:5:6:7:8:9');
    expect(ipRateLimitKey('1::2::3')).toBe('ip:1::2::3');
    expect(ipRateLimitKey('::ffff:999.1.1.1')).toBe('ip:::ffff:999.1.1.1');
  });

  it('o middleware usa a chave do /64', async () => {
    const t = setup();

    await t.api.request('/api/health', { headers: { 'cf-connecting-ip': '2001:DB8:1:2::abcd' } });

    expect(t.limiters.health_ip.keys).toEqual(['ip:2001:db8:1:2::/64']);
  });
});

describe('rate limit: limitador que não responde (timeout)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it(`depois de ${RATE_LIMITER_TIMEOUT_MS} ms trata como falha: passa e loga error TimeoutError`, async () => {
    vi.useFakeTimers();
    const t = setup();
    t.limiters.health_ip.limit = () => new Promise<boolean>(() => {}); // nunca resolve

    const pending = t.api.request('/api/health', { headers: { 'cf-connecting-ip': IP } });
    await vi.advanceTimersByTimeAsync(RATE_LIMITER_TIMEOUT_MS);
    const res = await pending;

    expect(res.status).toBe(200);
    expect(logsOf(spies.error)).toEqual([
      {
        level: 'error',
        event: 'rate_limit.limiter_failed',
        component: 'health_ip',
        error: 'TimeoutError',
      },
    ]);
  });

  it('antes do prazo a requisição continua esperando o limitador', async () => {
    vi.useFakeTimers();
    const t = setup();
    t.limiters.health_ip.limit = () => new Promise<boolean>(() => {});
    let done = false;

    const pending = Promise.resolve(
      t.api.request('/api/health', { headers: { 'cf-connecting-ip': IP } }),
    ).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(RATE_LIMITER_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBe(true);
  });
});
