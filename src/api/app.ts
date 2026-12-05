import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv } from './app-env';
import { buildDeps, type BuildDeps } from './deps';
import { errorName, log } from '../infra/log';
import { ordersRoutes } from './orders';
import { webhooksRoutes } from './webhooks';
import { rateLimit } from './rate-limit';
import { withTimeout } from './timeout';
import { API_CSP, PERMISSIONS_POLICY, STRICT_TRANSPORT_SECURITY } from '../security-headers';

export interface ApiOptions {
  /** Cada checagem do health falha se demorar mais que isto (o monitor vê 503, não timeout). */
  healthTimeoutMs: number;
}

const DEFAULT_OPTIONS: ApiOptions = { healthTimeoutMs: 3000 };

/**
 * API do site (tudo que começa com /api).
 * Fica separada do Astro para poder ser testada sozinha com `api.request(...)`.
 * `build` monta as dependências por requisição; nos testes, passe uma que devolve fakes.
 */
export function createApi(build: BuildDeps = buildDeps, options: ApiOptions = DEFAULT_OPTIONS) {
  const api = new Hono<AppEnv>().basePath('/api');

  // nosniff, Referrer-Policy: no-referrer, X-Frame-Options etc. em toda resposta da API (até
  // no 404 e no 500). HSTS e Permissions-Policy com os mesmos valores das páginas.
  api.use(
    secureHeaders({ strictTransportSecurity: STRICT_TRANSPORT_SECURITY, xFrameOptions: 'DENY' }),
  );
  // Permissions-Policy e CSP à mão, não pelas opções do secureHeaders:
  // - a opção `permissionsPolicy` recebe um objeto por diretiva e monta o texto ela mesma; o
  //   texto pronto de src/security-headers.ts (o mesmo do _headers) não teria como ser reusado;
  // - a opção `contentSecurityPolicy` sobrescreveria a CSP `sandbox` que as rotas de PDF põem.
  // Aqui a CSP da API só entra se a rota não pôs a sua.
  api.use(async (c, next) => {
    await next();
    c.header('Permissions-Policy', PERMISSIONS_POLICY);
    if (!c.res.headers.has('Content-Security-Policy')) {
      c.header('Content-Security-Policy', API_CSP);
    }
  });

  api.use(async (c, next) => {
    c.set('deps', build(c.env));
    await next();
  });

  /**
   * 200 se D1 e R2 respondem; 503 com os nomes dos componentes que falharam.
   * O erro técnico vai só para o log, nunca para a resposta.
   */
  api.get('/health', rateLimit('health_ip'), async (c) => {
    const checks = Object.entries(c.var.deps.healthChecks);
    const results = await Promise.allSettled(
      checks.map(([, check]) => withTimeout(check(), options.healthTimeoutMs)),
    );
    const failed = checks.filter((_, i) => results[i].status === 'rejected').map(([name]) => name);

    if (failed.length === 0) return c.json({ status: 'ok' });

    for (const [i, [name]] of checks.entries()) {
      const result = results[i];
      if (result.status === 'rejected') {
        // Só o nome, como no onError: a mensagem pode carregar dados.
        log.error({
          event: 'health.check_failed',
          component: name,
          error: errorName(result.reason),
        });
      }
    }
    return c.json({ status: 'error', failed }, 503);
  });

  api.route('/orders', ordersRoutes);
  api.route('/webhooks', webhooksRoutes);

  api.notFound((c) => c.json({ error: 'not_found' }, 404));

  api.onError((err, c) => {
    // Só o nome do erro: a mensagem de erro do banco (Drizzle) traz a query e os
    // parâmetros, que podem conter dados pessoais.
    log.error({ event: 'api.unhandled_error', error: errorName(err) });
    return c.json({ error: 'internal_error' }, 500);
  });

  return api;
}

export const api = createApi();
