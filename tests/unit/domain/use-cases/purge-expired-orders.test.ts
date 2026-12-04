import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  newDraftOrder,
  RETENTION_DAYS,
  UNPAID_RETENTION_HOURS,
  type Order,
} from '../../../../src/domain/orders';
import type { Clock, FileStorage } from '../../../../src/domain/ports';
import { purgeExpiredOrders } from '../../../../src/domain/use-cases/purge-expired-orders';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { reciboFormData } from '../../../helpers/order-fixtures';

const CRIADO_EM = new Date('2026-12-03T15:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const OPTIONS = { batchSize: 10, maxBatches: 5 };

/** Storage em memória que registra os deletes e pode falhar em chaves escolhidas. */
class FakeStorage implements FileStorage {
  readonly objects = new Map<string, Uint8Array>();
  readonly deleteCalls: string[] = [];
  readonly failOn = new Set<string>();

  async put(key: string, data: Uint8Array): Promise<void> {
    this.objects.set(key, data);
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.objects.get(key) ?? null;
  }
  async delete(key: string): Promise<void> {
    this.deleteCalls.push(key);
    if (this.failOn.has(key)) {
      const err = new Error(`R2 down for ${key}`);
      err.name = 'R2Error';
      throw err;
    }
    this.objects.delete(key);
  }
}

// O relógio do caso de uso é o `Date` do sistema sob `vi.useFakeTimers()`.
const systemClock: Clock = { now: () => new Date() };

let seq = 0;
function order(overrides: Partial<Order> = {}): Order {
  seq++;
  return {
    ...newDraftOrder({
      id: `ord-${String(seq).padStart(4, '0')}`,
      tokenHash: seq.toString(16).padStart(64, '0'),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: CRIADO_EM,
    }),
    ...overrides,
  };
}

function setup(...seeded: Order[]) {
  const orders = new InMemoryOrderRepository();
  const files = new FakeStorage();
  for (const o of seeded) {
    orders.seed(o);
    if (o.pdfKey) files.objects.set(o.pdfKey, new Uint8Array([1]));
  }
  return { orders, files, deps: { orders, files, clock: systemClock } };
}

const erased = (o: Order | null) =>
  o?.formData === null && o.email === null && o.pdfKey === null && o.status === 'expired';

describe('purgeExpiredOrders (relógio falso)', () => {
  beforeEach(() => {
    seq = 0;
    vi.useFakeTimers();
    vi.setSystemTime(CRIADO_EM);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pago vencido (30 dias) é apagado e o PDF some do storage', async () => {
    const pago = order({ status: 'delivered', pdfKey: 'pdf/a.pdf' });
    const { orders, files, deps } = setup(pago);
    vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS);

    const result = await purgeExpiredOrders(deps, OPTIONS);

    expect(result).toMatchObject({ erased: 1, skipped: 0, failed: 0 });
    expect(erased(await orders.findById(pago.id))).toBe(true);
    expect(files.objects.has('pdf/a.pdf')).toBe(false);
  });

  it('mantém o anônimo para métricas (template, versão, valor, datas)', async () => {
    const pago = order({ status: 'delivered', pdfKey: 'pdf/a.pdf' });
    const { orders, deps } = setup(pago);
    vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS);

    await purgeExpiredOrders(deps, OPTIONS);

    expect(await orders.findById(pago.id)).toMatchObject({
      templateId: pago.templateId,
      templateVersion: pago.templateVersion,
      priceCents: pago.priceCents,
      createdAt: pago.createdAt,
      expiresAt: pago.expiresAt,
    });
  });

  it('pago dentro dos 30 dias fica intacto', async () => {
    const pago = order({ status: 'delivered', pdfKey: 'pdf/a.pdf' });
    const { orders, files, deps } = setup(pago);
    vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS - 1);

    const result = await purgeExpiredOrders(deps, OPTIONS);

    expect(result.erased).toBe(0);
    expect(await orders.findById(pago.id)).toEqual(pago);
    expect(files.deleteCalls).toEqual([]);
  });

  it.each(['draft', 'awaiting_payment'] as const)(
    '%s some em 48 h; com 48 h menos 1 ms fica',
    async (status) => {
      const naoPago = order({ status });
      const { orders, deps } = setup(naoPago);

      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS - 1);
      await purgeExpiredOrders(deps, OPTIONS);
      expect(await orders.findById(naoPago.id)).toEqual(naoPago);

      vi.advanceTimersByTime(1);
      const result = await purgeExpiredOrders(deps, OPTIONS);
      expect(result.erased).toBe(1);
      expect(erased(await orders.findById(naoPago.id))).toBe(true);
    },
  );

  it('pago não some em 48 h (vale o prazo de 30 dias)', async () => {
    const pago = order({ status: 'paid' });
    const { orders, deps } = setup(pago);
    vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS + DAY_MS);

    await purgeExpiredOrders(deps, OPTIONS);

    expect(await orders.findById(pago.id)).toEqual(pago);
  });

  it('pedido sem PDF não chama o storage', async () => {
    const { files, deps } = setup(order({ status: 'draft' }));
    vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

    await purgeExpiredOrders(deps, OPTIONS);

    expect(files.deleteCalls).toEqual([]);
  });

  it('falha no storage mantém o pdfKey e os dados, não chama erasePersonalData e segue para os outros', async () => {
    const falha = order({ status: 'delivered', pdfKey: 'pdf/falha.pdf' });
    const ok = order({ status: 'delivered', pdfKey: 'pdf/ok.pdf' });
    const { orders, files, deps } = setup(falha, ok);
    files.failOn.add('pdf/falha.pdf');
    vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS);

    const result = await purgeExpiredOrders(deps, OPTIONS);

    expect(result).toMatchObject({ erased: 1, failed: 1, skipped: 0 });
    expect(result.failures).toEqual([
      { orderId: falha.id, stage: 'storage', cause: expect.objectContaining({ name: 'R2Error' }) },
    ]);
    expect(await orders.findById(falha.id)).toEqual(falha);
    expect(orders.eraseCalls).toEqual([ok.id]);
    expect(erased(await orders.findById(ok.id))).toBe(true);
  });

  it('o pedido que falhou no storage é apagado no dia seguinte, quando o storage volta', async () => {
    const pago = order({ status: 'delivered', pdfKey: 'pdf/a.pdf' });
    const { orders, files, deps } = setup(pago);
    files.failOn.add('pdf/a.pdf');
    vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS);
    await purgeExpiredOrders(deps, OPTIONS);

    files.failOn.clear();
    vi.advanceTimersByTime(DAY_MS);
    const result = await purgeExpiredOrders(deps, OPTIONS);

    expect(result.erased).toBe(1);
    expect(erased(await orders.findById(pago.id))).toBe(true);
    expect(files.objects.has('pdf/a.pdf')).toBe(false);
  });

  it('apaga o PDF antes do banco (ordem R2 → D1)', async () => {
    const pago = order({ status: 'delivered', pdfKey: 'pdf/a.pdf' });
    const { orders, files, deps } = setup(pago);
    const calls: string[] = [];
    const del = files.delete.bind(files);
    vi.spyOn(files, 'delete').mockImplementation(async (k) => {
      calls.push('storage');
      await del(k);
    });
    const erase = orders.erasePersonalData.bind(orders);
    vi.spyOn(orders, 'erasePersonalData').mockImplementation(async (ref) => {
      calls.push('database');
      return erase(ref);
    });
    vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS);

    await purgeExpiredOrders(deps, OPTIONS);

    expect(calls).toEqual(['storage', 'database']);
  });

  it('compare-and-set falso (pedido mudou no meio) conta como skipped, sem falha', async () => {
    const naoPago = order({ status: 'awaiting_payment' });
    const { orders, deps } = setup(naoPago);
    vi.spyOn(orders, 'erasePersonalData').mockResolvedValue(false);
    vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

    const result = await purgeExpiredOrders(deps, OPTIONS);

    expect(result).toMatchObject({ erased: 0, skipped: 1, failed: 0, failures: [] });
  });

  it('falha do banco no apagamento vira failure com stage database e não para a execução', async () => {
    const a = order({ status: 'draft' });
    const b = order({ status: 'draft' });
    const { orders, deps } = setup(a, b);
    const err = new Error('D1_ERROR');
    err.name = 'D1Error';
    orders.failOnErase = err;
    vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

    const result = await purgeExpiredOrders(deps, OPTIONS);

    expect(result.failed).toBe(2);
    expect(result.failures.map((f) => f.stage)).toEqual(['database', 'database']);
  });

  it('falha no listExpired sobe (o cron registra a execução como falha)', async () => {
    const { orders, deps } = setup();
    vi.spyOn(orders, 'listExpired').mockRejectedValue(new Error('db down'));

    await expect(purgeExpiredOrders(deps, OPTIONS)).rejects.toThrow('db down');
  });

  describe('lotes', () => {
    it('processa todos em vários lotes', async () => {
      const todos = Array.from({ length: 25 }, () => order({ status: 'draft' }));
      const { orders, deps } = setup(...todos);
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

      const result = await purgeExpiredOrders(deps, { batchSize: 10, maxBatches: 5 });

      expect(result).toMatchObject({ erased: 25, batches: 3, capped: false });
      expect(orders.all().every(erased)).toBe(true);
    });

    it('para no limite de lotes; o resto fica para o dia seguinte', async () => {
      const todos = Array.from({ length: 25 }, () => order({ status: 'draft' }));
      const { orders, deps } = setup(...todos);
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

      const result = await purgeExpiredOrders(deps, { batchSize: 10, maxBatches: 2 });

      expect(result).toMatchObject({ erased: 20, batches: 2, capped: true });
      expect(orders.all().filter((o) => !erased(o))).toHaveLength(5);
    });

    it('sem laço infinito: um lote inteiro falhando no storage não é pego de novo na mesma execução', async () => {
      const falhas = Array.from({ length: 10 }, (_, i) =>
        order({ status: 'delivered', pdfKey: `pdf/f${i}.pdf` }),
      );
      const depois = order({ status: 'delivered', pdfKey: 'pdf/ok.pdf' });
      const { orders, files, deps } = setup(...falhas, depois);
      for (const f of falhas) files.failOn.add(f.pdfKey ?? '');
      const listSpy = vi.spyOn(orders, 'listExpired');
      vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS);

      const result = await purgeExpiredOrders(deps, { batchSize: 10, maxBatches: 100 });

      expect(result).toMatchObject({ erased: 1, failed: 10, batches: 2 });
      expect(files.deleteCalls).toHaveLength(11);
      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(erased(await orders.findById(depois.id))).toBe(true);
    });

    it('para no teto de lotes e a execução seguinte continua de onde a fila parou', async () => {
      const todos = Array.from({ length: 25 }, () => order({ status: 'draft' }));
      const { orders, deps } = setup(...todos);
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);
      await purgeExpiredOrders(deps, { batchSize: 10, maxBatches: 2 });
      vi.advanceTimersByTime(DAY_MS);

      const segunda = await purgeExpiredOrders(deps, { batchSize: 10, maxBatches: 2 });

      expect(segunda).toMatchObject({ erased: 5, batches: 1 });
      expect(orders.all().every(erased)).toBe(true);
    });

    it('nenhum pedido é processado duas vezes na mesma execução, mesmo com skipped que continuam listáveis', async () => {
      // Pior caso para a paginação: todo compare-and-set falha, então todos os pedidos
      // continuam com dados e voltariam em qualquer consulta sem `afterId`.
      const todos = Array.from({ length: 7 }, () => order({ status: 'awaiting_payment' }));
      const { orders, deps } = setup(...todos);
      const erase = vi.spyOn(orders, 'erasePersonalData').mockResolvedValue(false);
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

      const result = await purgeExpiredOrders(deps, { batchSize: 2, maxBatches: 100 });

      const ids = erase.mock.calls.map(([ref]) => ref.id);
      expect(ids).toEqual(todos.map((o) => o.id));
      expect(result).toMatchObject({ erased: 0, skipped: 7, batches: 4 });
    });

    it('pedido já limpo (expired, sem dados) não é processado de novo', async () => {
      const pago = order({ status: 'delivered', pdfKey: 'pdf/a.pdf' });
      const { orders, files, deps } = setup(pago);
      vi.advanceTimersByTime(RETENTION_DAYS * DAY_MS);
      await purgeExpiredOrders(deps, OPTIONS);
      orders.eraseCalls = [];
      vi.advanceTimersByTime(DAY_MS);

      const segunda = await purgeExpiredOrders(deps, OPTIONS);

      expect(segunda).toEqual({
        erased: 0,
        skipped: 0,
        failed: 0,
        batches: 0,
        capped: false,
        failures: [],
      });
      expect(orders.eraseCalls).toEqual([]);
      expect(files.deleteCalls).toEqual(['pdf/a.pdf']);
    });

    it('lote exatamente cheio no último pedido: faz mais uma consulta e para na vazia', async () => {
      const todos = Array.from({ length: 4 }, () => order({ status: 'draft' }));
      const { orders, deps } = setup(...todos);
      const listSpy = vi.spyOn(orders, 'listExpired');
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

      const result = await purgeExpiredOrders(deps, { batchSize: 2, maxBatches: 10 });

      expect(result).toMatchObject({ erased: 4, batches: 2 });
      expect(listSpy).toHaveBeenCalledTimes(3);
      expect(listSpy.mock.calls.map(([, , afterId]) => afterId)).toEqual([
        undefined,
        todos[1].id,
        todos[3].id,
      ]);
    });

    it('última página cheia exatamente no teto: capped true (não dá para saber sem outro SELECT)', async () => {
      const todos = Array.from({ length: 20 }, () => order({ status: 'draft' }));
      const { deps } = setup(...todos);
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

      const result = await purgeExpiredOrders(deps, { batchSize: 10, maxBatches: 2 });

      expect(result).toMatchObject({ erased: 20, batches: 2, capped: true });
    });

    it('último lote incompleto no teto: capped false', async () => {
      const todos = Array.from({ length: 15 }, () => order({ status: 'draft' }));
      const { deps } = setup(...todos);
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

      const result = await purgeExpiredOrders(deps, { batchSize: 10, maxBatches: 2 });

      expect(result).toMatchObject({ erased: 15, batches: 2, capped: false });
    });

    it('status expired que ainda tem dado (defesa em profundidade) também é limpo', async () => {
      const sujo = order({ status: 'expired', pdfKey: 'pdf/sobra.pdf' });
      const { orders, files, deps } = setup(sujo);

      const result = await purgeExpiredOrders(deps, OPTIONS);

      expect(result.erased).toBe(1);
      expect(erased(await orders.findById(sujo.id))).toBe(true);
      expect(files.objects.has('pdf/sobra.pdf')).toBe(false);
    });

    it('sem nada vencido: uma consulta, zero lotes', async () => {
      const { orders, deps } = setup(order({ status: 'draft' }));
      const listSpy = vi.spyOn(orders, 'listExpired');

      const result = await purgeExpiredOrders(deps, OPTIONS);

      expect(result).toEqual({
        erased: 0,
        skipped: 0,
        failed: 0,
        batches: 0,
        capped: false,
        failures: [],
      });
      expect(listSpy).toHaveBeenCalledOnce();
    });

    it('usa o mesmo instante em todos os lotes', async () => {
      const todos = Array.from({ length: 3 }, () => order({ status: 'draft' }));
      const { orders, deps } = setup(...todos);
      const listSpy = vi.spyOn(orders, 'listExpired');
      vi.advanceTimersByTime(UNPAID_RETENTION_HOURS * HOUR_MS);

      await purgeExpiredOrders(deps, { batchSize: 1, maxBatches: 10 });

      const instants = listSpy.mock.calls.map(([now]) => now.getTime());
      expect(new Set(instants).size).toBe(1);
    });

    it.each([
      [{ batchSize: 0, maxBatches: 1 }],
      [{ batchSize: 1, maxBatches: 0 }],
      [{ batchSize: 1.5, maxBatches: 1 }],
      [{ batchSize: 1, maxBatches: Number.NaN }],
    ])('opções inválidas lançam RangeError (%o)', async (options) => {
      const { deps } = setup();

      await expect(purgeExpiredOrders(deps, options)).rejects.toThrow(RangeError);
    });
  });
});
