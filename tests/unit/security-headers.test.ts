import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import type { Deps } from '../../src/api/deps';
import type {
  CaptchaVerifier,
  FileStorage,
  OrderRepository,
  PaymentRepository,
} from '../../src/domain/ports';
import type { PaymentProvider } from '../../src/domain/payments/provider';
import type { TemplateCatalog } from '../../src/domain/templates';
import {
  API_CSP,
  PAGE_SECURITY_HEADERS,
  PERMISSIONS_POLICY,
  STRICT_TRANSPORT_SECURITY,
  withPageSecurityHeaders,
} from '../../src/security-headers';
import { allowAllRateLimiters } from './helpers/fake-rate-limiter';

// O handler do Astro só existe no build; aqui ele devolve o 404 que o Astro devolveria.
const astroHandle = vi.hoisted(() =>
  vi.fn<(request: Request, env: unknown, ctx: unknown) => Promise<Response>>(
    async () =>
      new Response('<h1>404</h1>', { status: 404, headers: { 'content-type': 'text/html' } }),
  ),
);
vi.mock('@astrojs/cloudflare/handler', () => ({ handle: astroHandle }));

function deps(health: () => Promise<void>): Deps {
  return {
    orders: {} as OrderRepository,
    payments: {} as PaymentRepository,
    paymentProvider: {} as PaymentProvider,
    files: {} as FileStorage,
    clock: { now: () => new Date('2026-12-05T12:00:00.000Z') },
    captcha: {} as CaptchaVerifier,
    templates: {} as TemplateCatalog,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: { db: health },
  };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  astroHandle.mockClear();
});

function expectApiHeaders(res: Response) {
  expect(res.headers.get('strict-transport-security')).toBe(STRICT_TRANSPORT_SECURITY);
  expect(res.headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
}

describe('cabeçalhos da API', () => {
  it('200 (health) com HSTS, Permissions-Policy, nosniff e no-referrer', async () => {
    const api = createApi(() => deps(async () => {}));
    expectApiHeaders(await api.request('/api/health'));
  });

  it('404 da API também', async () => {
    const api = createApi(() => deps(async () => {}));
    const res = await api.request('/api/nao-existe');
    expect(res.status).toBe(404);
    expectApiHeaders(res);
  });

  it('500 (erro não tratado) também', async () => {
    const api = createApi(() => {
      throw new Error('deps quebradas');
    });
    const res = await api.request('/api/health');
    expect(res.status).toBe(500);
    expectApiHeaders(res);
  });

  it('HSTS de um ano com subdomínios, sem preload (decisão registrada no architecture.md)', () => {
    expect(STRICT_TRANSPORT_SECURITY).toBe('max-age=31536000; includeSubDomains');
    expect(STRICT_TRANSPORT_SECURITY).not.toContain('preload');
  });

  it('Permissions-Policy desliga câmera, microfone, localização e pagamento, mas não o clipboard', () => {
    for (const feature of ['camera', 'microphone', 'geolocation', 'payment']) {
      expect(PERMISSIONS_POLICY).toContain(`${feature}=()`);
    }
    // O botão "Copiar" do Pix usa a área de transferência.
    expect(PERMISSIONS_POLICY).not.toContain('clipboard');
  });
});

describe('public/_headers', () => {
  it('põe em /* exatamente os cabeçalhos de PAGE_SECURITY_HEADERS', () => {
    const text = readFileSync(join(import.meta.dirname, '../../public/_headers'), 'utf8');
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '' && !l.startsWith('#'));
    expect(lines[0]).toBe('/*');
    const headers = Object.fromEntries(
      lines.slice(1).map((l) => {
        const i = l.indexOf(':');
        return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
      }),
    );
    expect(headers).toEqual(PAGE_SECURITY_HEADERS);
  });
});

describe('withPageSecurityHeaders', () => {
  it('completa os cabeçalhos que faltam, mantendo status, corpo e os que já existem', async () => {
    const original = new Response('oi', {
      status: 404,
      headers: { 'content-security-policy': "default-src 'none'", 'content-type': 'text/plain' },
    });

    const res = withPageSecurityHeaders(original);

    expect(res.status).toBe(404);
    expect(await res.text()).toBe('oi');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(res.headers.get('content-type')).toBe('text/plain');
    for (const [name, value] of Object.entries(PAGE_SECURITY_HEADERS)) {
      if (name !== 'Content-Security-Policy') expect(res.headers.get(name)).toBe(value);
    }
  });

  it('funciona com resposta de cabeçalhos imutáveis (ex.: vinda de fetch)', () => {
    const immutable = Response.redirect('https://example.com/', 302);
    expect(() => immutable.headers.set('x-test', '1')).toThrow();

    const res = withPageSecurityHeaders(immutable);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://example.com/');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });
});

describe('src/worker.ts', () => {
  it('página que chega ao Worker (404 do Astro) sai com todos os cabeçalhos de página', async () => {
    const { default: worker } = await import('../../src/worker');
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };

    const res = await worker.fetch(
      // O tipo do Worker espera o `cf` da borda, que um Request de teste não tem.
      new Request('https://docgen.test/pagina-que-nao-existe') as Request<
        unknown,
        IncomingRequestCfProperties
      >,
      {} as Env,
      ctx as unknown as ExecutionContext,
    );

    expect(astroHandle).toHaveBeenCalledOnce();
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('<h1>404</h1>');
    for (const [name, value] of Object.entries(PAGE_SECURITY_HEADERS)) {
      expect(res.headers.get(name)).toBe(value);
    }
  });
});

describe('cabeçalhos da API: pior caso', () => {
  const okApi = () => createApi(() => deps(async () => {}));
  const brokenApi = () =>
    createApi(() => {
      throw new Error('deps quebradas');
    });

  it.each([
    { label: '200 (health)', api: okApi, path: '/api/health', status: 200 },
    {
      label: '503 (health falhou)',
      api: () => createApi(() => deps(async () => Promise.reject(new Error('d1')))),
      path: '/api/health',
      status: 503,
    },
    { label: '404 (rota desconhecida)', api: okApi, path: '/api/nao-existe', status: 404 },
    { label: '404 (caminho /api puro)', api: okApi, path: '/api', status: 404 },
    { label: '500 (erro não tratado)', api: brokenApi, path: '/api/health', status: 500 },
  ])(
    '$label: HSTS, Permissions-Policy, nosniff, no-referrer e X-Frame-Options',
    async ({ api, path, status }) => {
      const res = await api().request(path);

      expect(res.status).toBe(status);
      expectApiHeaders(res);
      expect(res.headers.get('x-frame-options')).toBe('DENY');
    },
  );

  /** Nenhum site põe a API num iframe, e nada carrega a partir de uma resposta JSON. */
  it("respostas da API trazem CSP default-src 'none' com frame-ancestors 'none'", async () => {
    const res = await okApi().request('/api/health');

    expect(res.headers.get('content-security-policy')).toBe(API_CSP);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
});

describe('withPageSecurityHeaders: nunca sobrescreve', () => {
  it.each(Object.keys(PAGE_SECURITY_HEADERS))(
    '%s que já veio na resposta (em minúsculas e com outro valor) é mantido, sem duplicar',
    (name) => {
      const original = new Response('x', {
        headers: { [name.toLowerCase()]: 'valor-proprio-zzq' },
      });

      const res = withPageSecurityHeaders(original);

      expect(res.headers.get(name)).toBe('valor-proprio-zzq');
      expect([...res.headers.keys()].filter((k) => k === name.toLowerCase())).toHaveLength(1);
    },
  );

  it('não altera a resposta original (devolve uma cópia)', () => {
    const original = new Response('x');

    withPageSecurityHeaders(original);

    expect(original.headers.get('strict-transport-security')).toBeNull();
  });
});

describe('src/worker.ts: quem completa os cabeçalhos', () => {
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };

  async function workerFetch(url: string) {
    const { default: worker } = await import('../../src/worker');
    return worker.fetch(
      new Request(url) as Request<unknown, IncomingRequestCfProperties>,
      {} as Env,
      ctx as unknown as ExecutionContext,
    );
  }

  it.each(['https://docgen.test/api', 'https://docgen.test/api/nao-existe'])(
    '%s vai para o Hono (não para o Astro) e sai com os cabeçalhos da API',
    async (url) => {
      const res = await workerFetch(url);

      expect(astroHandle).not.toHaveBeenCalled();
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
      expectApiHeaders(res);
    },
  );

  it('/apiary (só começa com "api") é página: vai para o Astro e ganha os cabeçalhos de página', async () => {
    const res = await workerFetch('https://docgen.test/apiary');

    expect(astroHandle).toHaveBeenCalledOnce();
    expect(res.headers.get('content-security-policy')).toBe(
      PAGE_SECURITY_HEADERS['Content-Security-Policy'],
    );
  });

  it('página do Astro com CSP própria e status 500: mantém a CSP dela e completa o resto', async () => {
    astroHandle.mockResolvedValueOnce(
      new Response('erro', {
        status: 500,
        headers: { 'content-security-policy': "default-src 'self'", 'content-type': 'text/html' },
      }),
    );

    const res = await workerFetch('https://docgen.test/pagina');

    expect(res.status).toBe(500);
    expect(res.headers.get('content-security-policy')).toBe("default-src 'self'");
    expect(res.headers.get('strict-transport-security')).toBe(STRICT_TRANSPORT_SECURITY);
    expect(res.headers.get('permissions-policy')).toBe(PERMISSIONS_POLICY);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });
});
