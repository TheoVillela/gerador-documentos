import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { newDraftOrder, UNPAID_RETENTION_HOURS } from '../../src/domain/orders';
import type { FileStorage } from '../../src/domain/ports';
import {
  DEFAULT_PURGE_MAX_ORDERS,
  handleScheduled,
  MAX_PURGE_MAX_ORDERS,
  maxD1QueriesFor,
  parseMaxOrdersPerRun,
  PURGE_OPTIONS,
  purgeOptionsFor,
  runPurge,
} from '../../src/scheduled';
import { InMemoryOrderRepository } from './helpers/in-memory-order-repository';
import { MARCADORES_PESSOAIS, reciboFormData } from '../helpers/order-fixtures';

const CRIADO_EM = new Date('2026-12-03T15:00:00.000Z');
const DEPOIS = new Date(CRIADO_EM.getTime() + UNPAID_RETENTION_HOURS * 60 * 60 * 1000);
const EMAIL = 'zzq.ficticio@example.com';

function seed(orders: InMemoryOrderRepository, pdfKey: string | null = null) {
  const order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: crypto.randomUUID().replaceAll('-', '').padEnd(64, '0'),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: EMAIL,
      priceCents: 990,
      now: CRIADO_EM,
    }),
    ...(pdfKey ? { status: 'delivered' as const, pdfKey, expiresAt: CRIADO_EM } : {}),
  };
  orders.seed(order);
  return order;
}

function storage(fail = false): FileStorage {
  return {
    put: async () => {},
    get: async () => null,
    delete: async () => {
      if (fail) {
        const err = new Error(`segredo na mensagem ${EMAIL}`);
        err.name = 'R2Error';
        throw err;
      }
    },
  };
}

const lines = (spy: MockInstance) =>
  spy.mock.calls.map(([l]) => JSON.parse(String(l)) as Record<string, unknown>);

describe('cron de limpeza (src/scheduled.ts)', () => {
  let info: MockInstance;
  let error: MockInstance;

  beforeEach(() => {
    info = vi.spyOn(console, 'log').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('handleScheduled monta as deps com o env e passa a limpeza ao waitUntil', async () => {
    const orders = new InMemoryOrderRepository();
    const order = seed(orders);
    const env = {} as Env;
    const build = vi.fn(() => ({ orders, files: storage(), clock: { now: () => DEPOIS } }));
    const waitUntil = vi.fn();

    handleScheduled(env, { waitUntil }, build);

    expect(build).toHaveBeenCalledWith(env);
    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0][0];
    expect((await orders.findById(order.id))?.status).toBe('expired');
  });

  it('loga cron.purge_done com as contagens', async () => {
    const orders = new InMemoryOrderRepository();
    seed(orders);
    seed(orders);

    await runPurge({ orders, files: storage(), clock: { now: () => DEPOIS } });

    expect(lines(info)).toEqual([
      expect.objectContaining({
        level: 'info',
        event: 'cron.purge_done',
        erased: 2,
        skipped: 0,
        failed: 0,
        batches: 1,
      }),
    ]);
  });

  it('falha no storage: log de erro com order_id e nome do erro, sem mensagem nem dado pessoal', async () => {
    const orders = new InMemoryOrderRepository();
    const order = seed(orders, 'pdf/x.pdf');

    await runPurge({ orders, files: storage(true), clock: { now: () => DEPOIS } });

    expect(lines(error)).toEqual([
      {
        level: 'error',
        event: 'cron.purge_failed',
        order_id: order.id,
        stage: 'storage',
        error: 'R2Error',
      },
    ]);
    const all = [...error.mock.calls, ...info.mock.calls].join('\n');
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain('segredo');
    expect(all).not.toContain('pdf/x.pdf');
  });

  it('falha geral (banco fora do ar) loga cron.purge_crashed e relança', async () => {
    const orders = new InMemoryOrderRepository();
    const err = new Error('D1 down');
    err.name = 'D1Error';
    vi.spyOn(orders, 'listExpired').mockRejectedValue(err);

    await expect(
      runPurge({ orders, files: storage(), clock: { now: () => DEPOIS } }),
    ).rejects.toThrow('D1 down');

    expect(lines(error)).toEqual([
      { level: 'error', event: 'cron.purge_crashed', error: 'D1Error' },
    ]);
  });

  it('cron.purge_done só tem nível, evento, contagens e duração (lista fechada de campos)', async () => {
    const orders = new InMemoryOrderRepository();
    seed(orders);

    await runPurge({ orders, files: storage(), clock: { now: () => DEPOIS } });

    expect(Object.keys(lines(info)[0]).sort()).toEqual(
      ['batches', 'duration_ms', 'erased', 'event', 'failed', 'level', 'skipped'].sort(),
    );
  });

  it('nenhuma linha de log tem dado do formulário ou e-mail, mesmo com falhas no storage e no banco', async () => {
    const orders = new InMemoryOrderRepository();
    seed(orders, 'pdf/falha.pdf');
    seed(orders);
    const dbErr = new Error(`UPDATE orders SET ... ${EMAIL} ${String(MARCADORES_PESSOAIS[0])}`);
    dbErr.name = 'D1Error';
    orders.failOnErase = dbErr;

    await runPurge({ orders, files: storage(true), clock: { now: () => DEPOIS } });

    const all = [...error.mock.calls, ...info.mock.calls].map(String).join('\n');
    for (const marcador of [...MARCADORES_PESSOAIS, EMAIL, 'pdf/falha.pdf', 'UPDATE']) {
      expect(all).not.toContain(marcador);
    }
  });

  it('falha no banco ao apagar: log cron.purge_failed com stage database e só o nome do erro', async () => {
    const orders = new InMemoryOrderRepository();
    const order = seed(orders);
    const err = new Error(`constraint ${EMAIL}`);
    err.name = 'D1Error';
    orders.failOnErase = err;

    await runPurge({ orders, files: storage(), clock: { now: () => DEPOIS } });

    expect(lines(error)).toEqual([
      {
        level: 'error',
        event: 'cron.purge_failed',
        order_id: order.id,
        stage: 'database',
        error: 'D1Error',
      },
    ]);
    expect(lines(info)[0]).toMatchObject({ event: 'cron.purge_done', failed: 1, erased: 0 });
  });

  it('cron.purge_crashed não leva a mensagem do erro (pode ter SQL ou dado)', async () => {
    const orders = new InMemoryOrderRepository();
    const err = new Error(`SELECT * FROM orders WHERE email = '${EMAIL}'`);
    err.name = 'D1Error';
    vi.spyOn(orders, 'listExpired').mockRejectedValue(err);

    await expect(runPurge({ orders, files: storage(), clock: { now: () => DEPOIS } })).rejects.toBe(
      err,
    );

    const all = error.mock.calls.map(String).join('\n');
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain('SELECT');
    expect(info).not.toHaveBeenCalled();
  });

  it('handleScheduled: quando a limpeza quebra, a promessa do waitUntil rejeita (execução falha no painel)', async () => {
    const orders = new InMemoryOrderRepository();
    vi.spyOn(orders, 'listExpired').mockRejectedValue(new Error('D1 down'));
    const waitUntil = vi.fn();

    handleScheduled({} as Env, { waitUntil }, () => ({
      orders,
      files: storage(),
      clock: { now: () => DEPOIS },
    }));

    await expect(waitUntil.mock.calls[0][0]).rejects.toThrow('D1 down');
  });

  it('handleScheduled: erro ao montar as deps sobe na hora (não some dentro do waitUntil)', () => {
    const waitUntil = vi.fn();

    expect(() =>
      handleScheduled({} as Env, { waitUntil }, () => {
        throw new Error('binding ausente');
      }),
    ).toThrow('binding ausente');
    expect(waitUntil).not.toHaveBeenCalled();
  });

  describe('orçamento por execução (limites do D1)', () => {
    let warn: MockInstance;
    beforeEach(() => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('o padrão cabe nas 50 consultas ao D1 do Workers Free (40 pedidos, 44 consultas)', () => {
      expect(DEFAULT_PURGE_MAX_ORDERS).toBe(40);
      expect(PURGE_OPTIONS).toEqual({ batchSize: 10, maxBatches: 4 });
      expect(maxD1QueriesFor(PURGE_OPTIONS)).toBe(44);
      expect(maxD1QueriesFor(PURGE_OPTIONS)).toBeLessThanOrEqual(50);
    });

    it('o teto do override cabe nas 1000 consultas do Workers Paid', () => {
      const options = purgeOptionsFor(MAX_PURGE_MAX_ORDERS);

      expect(maxD1QueriesFor(options)).toBeLessThanOrEqual(1000);
    });

    it.each([1, 7, 10, 40, 45, 99, 900])(
      'purgeOptionsFor(%i) nunca passa do número de pedidos pedido',
      (max) => {
        const options = purgeOptionsFor(max);

        expect(options.batchSize * options.maxBatches).toBeLessThanOrEqual(max);
        expect(options.batchSize).toBeGreaterThanOrEqual(1);
        expect(options.maxBatches).toBeGreaterThanOrEqual(1);
      },
    );

    it.each([
      ['40', 40],
      ['1', 1],
      ['900', 900],
      [' 120 ', 120],
    ])('parse de "%s" → %i, sem warn', (raw, esperado) => {
      expect(parseMaxOrdersPerRun(raw)).toBe(esperado);
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([undefined, ''])('ausente (%o) → padrão, sem warn', (raw) => {
      expect(parseMaxOrdersPerRun(raw)).toBe(DEFAULT_PURGE_MAX_ORDERS);
      expect(warn).not.toHaveBeenCalled();
    });

    it.each(['0', '-5', '901', '1e3', '12.5', 'abc', '40abc', '0x20', '99999999999999999999'])(
      'inválido "%s" → padrão e log warn sem o valor',
      (raw) => {
        expect(parseMaxOrdersPerRun(raw)).toBe(DEFAULT_PURGE_MAX_ORDERS);
        expect(lines(warn)).toEqual([
          {
            level: 'warn',
            event: 'cron.purge_config_invalid',
            error: 'invalid_purge_max_orders_per_run',
          },
        ]);
      },
    );

    it('handleScheduled usa PURGE_MAX_ORDERS_PER_RUN do env', async () => {
      const orders = new InMemoryOrderRepository();
      for (let i = 0; i < 5; i++) seed(orders);
      const waitUntil = vi.fn();

      handleScheduled({ PURGE_MAX_ORDERS_PER_RUN: '3' } as unknown as Env, { waitUntil }, () => ({
        orders,
        files: storage(),
        clock: { now: () => DEPOIS },
      }));
      await waitUntil.mock.calls[0][0];

      expect(orders.all().filter((o) => o.status === 'expired')).toHaveLength(3);
    });

    it('fila maior que o orçamento: log warn cron.purge_capped com as contagens', async () => {
      const orders = new InMemoryOrderRepository();
      for (let i = 0; i < 5; i++) seed(orders);

      await runPurge(
        { orders, files: storage(), clock: { now: () => DEPOIS } },
        { batchSize: 2, maxBatches: 2 },
      );

      expect(lines(warn)).toEqual([
        { level: 'warn', event: 'cron.purge_capped', erased: 4, batches: 2 },
      ]);
    });

    it('fila que cabe no orçamento: sem cron.purge_capped', async () => {
      const orders = new InMemoryOrderRepository();
      for (let i = 0; i < 3; i++) seed(orders);

      await runPurge(
        { orders, files: storage(), clock: { now: () => DEPOIS } },
        { batchSize: 2, maxBatches: 2 },
      );

      expect(warn).not.toHaveBeenCalled();
    });
  });
});
