import { Hono } from 'hono';
import { buildDeps, type BuildDeps, type Deps } from './deps';

type AppEnv = { Bindings: Env; Variables: { deps: Deps } };

export interface ApiOptions {
  /** Cada checagem do health falha se demorar mais que isto (o monitor vê 503, não timeout). */
  healthTimeoutMs: number;
}

const DEFAULT_OPTIONS: ApiOptions = { healthTimeoutMs: 3000 };

class TimeoutError extends Error {
  override name = 'TimeoutError';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * API do site (tudo que começa com /api).
 * Fica separada do Astro para poder ser testada sozinha com `api.request(...)`.
 * `build` monta as dependências por requisição; nos testes, passe uma que devolve fakes.
 */
export function createApi(build: BuildDeps = buildDeps, options: ApiOptions = DEFAULT_OPTIONS) {
  const api = new Hono<AppEnv>().basePath('/api');

  api.use(async (c, next) => {
    c.set('deps', build(c.env));
    await next();
  });

  /**
   * 200 se D1 e R2 respondem; 503 com os nomes dos componentes que falharam.
   * O erro técnico vai só para o log, nunca para a resposta.
   */
  api.get('/health', async (c) => {
    const checks = Object.entries(c.var.deps.healthChecks);
    const results = await Promise.allSettled(
      checks.map(([, check]) => withTimeout(check(), options.healthTimeoutMs)),
    );
    const failed = checks.filter((_, i) => results[i].status === 'rejected').map(([name]) => name);

    if (failed.length === 0) return c.json({ status: 'ok' });

    for (const [i, [name]] of checks.entries()) {
      const result = results[i];
      if (result.status === 'rejected') {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'health.check_failed',
            component: name,
            // Só o nome, como no onError: a mensagem pode carregar dados.
            error: result.reason instanceof Error ? result.reason.name : 'unknown',
          }),
        );
      }
    }
    return c.json({ status: 'error', failed }, 503);
  });

  api.notFound((c) => c.json({ error: 'not_found' }, 404));

  api.onError((err, c) => {
    // Só o nome do erro: a mensagem de erro do banco (Drizzle) traz a query e os
    // parâmetros, que podem conter dados pessoais.
    console.error(
      JSON.stringify({ level: 'error', event: 'api.unhandled_error', error: err.name }),
    );
    return c.json({ error: 'internal_error' }, 500);
  });

  return api;
}

export const api = createApi();
