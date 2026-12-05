import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../src/api/app';
import type { Deps, HealthCheck } from '../../src/api/deps';
import type {
  CaptchaVerifier,
  FileStorage,
  OrderRepository,
  PaymentRepository,
} from '../../src/domain/ports';
import type { PaymentProvider } from '../../src/domain/payments/provider';
import type { TemplateCatalog } from '../../src/domain/templates';
import { allowAllRateLimiters } from './helpers/fake-rate-limiter';

/** Deps falsas: só os healthChecks importam aqui; o resto nunca é chamado. */
function fakeDeps(healthChecks: Record<string, HealthCheck>): Deps {
  return {
    orders: {} as OrderRepository,
    payments: {} as PaymentRepository,
    paymentProvider: {} as PaymentProvider,
    files: {} as FileStorage,
    clock: { now: () => new Date('2026-12-02T12:00:00.000Z') },
    captcha: {} as CaptchaVerifier,
    templates: {} as TemplateCatalog,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks,
  };
}

const ok: HealthCheck = async () => {};
const falha =
  (mensagem: string): HealthCheck =>
  async () => {
    throw new Error(mensagem);
  };

/** Cada log do console.error, já convertido de JSON. */
function logsJson(spy: MockInstance): Record<string, unknown>[] {
  return spy.mock.calls.map(([linha]) => JSON.parse(String(linha)) as Record<string, unknown>);
}

describe('API (createApi com dependências falsas)', () => {
  let consoleError: MockInstance;

  beforeEach(() => {
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  describe('GET /api/health', () => {
    it('responde 200 com status ok quando todos os componentes respondem', async () => {
      const api = createApi(() => fakeDeps({ db: ok, files: ok }));

      const res = await api.request('/api/health');

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: 'ok' });
    });

    it('não loga nada quando está tudo ok', async () => {
      const api = createApi(() => fakeDeps({ db: ok, files: ok }));

      await api.request('/api/health');

      expect(consoleError).not.toHaveBeenCalled();
    });

    it('responde 503 com o nome do componente que falhou', async () => {
      const api = createApi(() => fakeDeps({ db: falha('D1_ERROR: no such table'), files: ok }));

      const res = await api.request('/api/health');

      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: 'error', failed: ['db'] });
    });

    it('não expõe a mensagem do erro interno na resposta', async () => {
      const api = createApi(() =>
        fakeDeps({ db: falha('D1_ERROR: segredo interno da query'), files: ok }),
      );

      const res = await api.request('/api/health');

      const corpo = await res.text();
      expect(corpo).not.toContain('segredo interno');
      expect(corpo).not.toContain('D1_ERROR');
    });

    it('lista todos os componentes que falharam', async () => {
      const api = createApi(() =>
        fakeDeps({ db: falha('banco fora'), files: falha('bucket fora') }),
      );

      const res = await api.request('/api/health');

      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: 'error', failed: ['db', 'files'] });
    });

    it('trata como falha um check que rejeita com valor que não é Error', async () => {
      const api = createApi(() =>
        fakeDeps({
          db: ok,
          files: () => Promise.reject('timeout'),
        }),
      );

      const res = await api.request('/api/health');

      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: 'error', failed: ['files'] });
    });

    it('loga a falha em JSON estruturado com o componente', async () => {
      const api = createApi(() => fakeDeps({ db: falha('banco fora'), files: ok }));

      await api.request('/api/health');

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(logsJson(consoleError)[0]).toEqual({
        level: 'error',
        event: 'health.check_failed',
        component: 'db',
        error: 'Error',
      });
    });

    it('loga só o nome do erro, nunca a mensagem', async () => {
      const api = createApi(() =>
        fakeDeps({ db: falha('Failed query: params joana.exemplo@example.com'), files: ok }),
      );

      await api.request('/api/health');

      const linha = String(consoleError.mock.calls[0][0]);
      expect(linha).not.toContain('joana.exemplo@example.com');
      expect(linha).not.toContain('Failed query');
    });

    it("rejeição que não é Error é logada como 'unknown'", async () => {
      const api = createApi(() => fakeDeps({ db: () => Promise.reject('timeout cru') }));

      await api.request('/api/health');

      expect(logsJson(consoleError)[0]).toMatchObject({ component: 'db', error: 'unknown' });
    });

    describe('timeout de cada checagem', () => {
      const nuncaResolve: HealthCheck = () => new Promise<void>(() => {});

      it('checagem que nunca responde vira 503 com o componente em failed', async () => {
        const api = createApi(() => fakeDeps({ db: ok, files: nuncaResolve }), {
          healthTimeoutMs: 20,
        });

        const res = await api.request('/api/health');

        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ status: 'error', failed: ['files'] });
      });

      it("checagem que estoura o prazo é logada com error 'TimeoutError'", async () => {
        const api = createApi(() => fakeDeps({ db: nuncaResolve }), { healthTimeoutMs: 20 });

        await api.request('/api/health');

        expect(logsJson(consoleError)[0]).toMatchObject({
          component: 'db',
          error: 'TimeoutError',
        });
      });

      it('checagem que responde dentro do prazo continua ok', async () => {
        const lenta: HealthCheck = () => new Promise<void>((r) => setTimeout(r, 5));
        const api = createApi(() => fakeDeps({ db: lenta }), { healthTimeoutMs: 200 });

        const res = await api.request('/api/health');

        expect(res.status).toBe(200);
      });
    });

    it('loga uma linha por componente que falhou', async () => {
      const api = createApi(() =>
        fakeDeps({ db: falha('banco fora'), files: falha('bucket fora') }),
      );

      await api.request('/api/health');

      expect(logsJson(consoleError).map((l) => l.component)).toEqual(['db', 'files']);
    });

    it('monta as dependências a cada requisição (recebe o env do Worker)', async () => {
      const build = vi.fn(() => fakeDeps({ db: ok }));
      const api = createApi(build);
      const env = { marcador: 'env-de-teste' } as unknown as Env;

      await api.request('/api/health', {}, env);

      expect(build).toHaveBeenCalledWith(env);
    });
  });

  describe('rotas desconhecidas', () => {
    it('rota desconhecida em /api responde 404 em JSON', async () => {
      const api = createApi(() => fakeDeps({}));

      const res = await api.request('/api/nao-existe');

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    });
  });

  describe('erro não tratado (onError)', () => {
    // E-mail fictício simulando dado pessoal dentro da mensagem de erro (ex.: query do Drizzle).
    const MENSAGEM_COM_DADO_PESSOAL = 'Failed query: insert ... params: joana.exemplo@example.com';

    function apiComRotaQueQuebra() {
      const api = createApi(() => fakeDeps({}));
      api.get('/teste-erro', () => {
        throw new Error(MENSAGEM_COM_DADO_PESSOAL);
      });
      return api;
    }

    it('responde 500 com erro genérico em JSON', async () => {
      const api = apiComRotaQueQuebra();

      const res = await api.request('/api/teste-erro');

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal_error' });
    });

    it('loga só o nome do erro, sem a mensagem (que pode ter dados pessoais)', async () => {
      const api = apiComRotaQueQuebra();

      await api.request('/api/teste-erro');

      expect(consoleError).toHaveBeenCalledTimes(1);
      const linha = String(consoleError.mock.calls[0][0]);
      expect(linha).not.toContain('joana.exemplo@example.com');
      expect(JSON.parse(linha)).toEqual({
        level: 'error',
        event: 'api.unhandled_error',
        error: 'Error',
      });
    });

    it('falha ao montar as dependências também vira 500 genérico', async () => {
      const api = createApi(() => {
        throw new TypeError(MENSAGEM_COM_DADO_PESSOAL);
      });

      const res = await api.request('/api/health');

      expect(res.status).toBe(500);
      expect(await res.text()).not.toContain('joana.exemplo@example.com');
      expect(logsJson(consoleError)[0]).toMatchObject({ error: 'TypeError' });
    });
  });
});
