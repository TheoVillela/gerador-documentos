import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { buildDeps, type Deps } from '../../src/api/deps';
import { orders, payments } from '../../src/db/schema';
import { newDraftOrder, RETENTION_DAYS, type Order } from '../../src/domain/orders';
import type { Payment } from '../../src/domain/payments/payment';
import { LOCKED_TEXT, WATERMARK_TEXT } from '../../src/domain/pdf';
import { generateToken, hashToken } from '../../src/domain/token';
import { deliverOrder } from '../../src/domain/use-cases/deliver-order';
import { purgeExpiredOrders } from '../../src/domain/use-cases/purge-expired-orders';
import { createDb, type Db } from '../../src/infra/d1/db';
import { handleScheduled } from '../../src/scheduled';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { D1PaymentRepository } from '../../src/infra/d1/payment-repository';
import { R2FileStorage } from '../../src/infra/r2-file-storage';
import { FakeCaptcha, reciboFormData } from '../helpers/order-fixtures';
import { FakePaymentProvider } from '../unit/helpers/fake-payment-provider';
import { readPdf } from '../unit/helpers/pdf-reader';
import { createTestPlatform } from './helpers/d1';

const REF = 'ORD01JFICTICIOENTREGA00001';
const UUID = /^pdf\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Entrega do PDF de ponta a ponta com o composition root real: D1 e R2 do workerd local,
 * templates de verdade. Falsos: só o gateway (webhook já autenticado, cobrança paga) e o
 * captcha. O relógio é o do sistema (o pedido é criado "agora").
 */
describe('Entrega e download com D1 e R2 reais', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let provider: FakePaymentProvider;
  /** Quando definido, o `put` do R2 falha (uma vez por valor). */
  let failNextPut: Error | null;
  let api: ReturnType<typeof createApi>;

  function deps(env: Env): Deps {
    const base = buildDeps(env);
    const real = base.files;
    return {
      ...base,
      paymentProvider: provider,
      captcha: new FakeCaptcha('ok'),
      files: {
        put: async (key, data, type) => {
          if (failNextPut) {
            const err = failNextPut;
            failNextPut = null;
            throw err;
          }
          await real.put(key, data, type);
        },
        get: (key) => real.get(key),
        delete: (key) => real.delete(key),
      },
    };
  }

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    api = createApi(deps);
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
    const listed = await platform.files.list();
    for (const object of listed.objects) await platform.files.delete(object.key);
    provider = new FakePaymentProvider();
    provider.webhookResult = { ok: true, providerRef: REF };
    provider.charges.set(REF, {
      providerRef: REF,
      status: 'paid',
      amountCents: 990,
      paidAt: new Date(),
    });
    failNextPut = null;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  async function pedido(status: Order['status'] = 'awaiting_payment') {
    const token = generateToken();
    const order: Order = {
      ...newDraftOrder({
        id: crypto.randomUUID(),
        tokenHash: await hashToken(token),
        templateId: 'recibo',
        templateVersion: 1,
        formData: reciboFormData(),
        email: 'zzq.ficticio@example.com',
        priceCents: 990,
        now: new Date(),
      }),
      status,
    };
    await new D1OrderRepository(db).create(order);
    const payment: Payment = {
      id: crypto.randomUUID(),
      orderId: order.id,
      provider: 'mercadopago',
      providerRef: REF,
      method: 'pix',
      amountCents: 990,
      status: status === 'awaiting_payment' ? 'pending' : 'paid',
      createdAt: new Date(),
      paidAt: status === 'awaiting_payment' ? null : new Date(),
      pixCopyPaste: '00020126BRCODEFICTICIO6304ABCD',
      pixQrPngBase64: null,
      pixExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
    };
    await new D1PaymentRepository(db).create(payment);
    return { token, order };
  }

  const webhook = () =>
    api.request(
      `/api/webhooks/pix?data.id=${REF}&type=order`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'order', data: { id: REF } }),
      },
      platform.env,
    );

  const download = (token: string) =>
    api.request(
      '/api/orders/current/download',
      { headers: { authorization: `Bearer ${token}` } },
      platform.env,
    );

  async function pdfKeysInR2(): Promise<string[]> {
    const listed = await platform.files.list({ prefix: 'pdf/' });
    return listed.objects.map((o) => o.key);
  }

  async function row(id: string) {
    const [found] = await db.select().from(orders);
    expect(found?.id).toBe(id);
    return found;
  }

  it('webhook confirmado → delivered, PDF final no R2 em pdf/<uuid>, download devolve o mesmo arquivo', async () => {
    const { token, order } = await pedido();

    expect((await webhook()).status).toBe(200);

    const saved = await row(order.id);
    expect(saved.status).toBe('delivered');
    expect(saved.pdfKey).toMatch(UUID);
    expect(saved.pdfKey).not.toContain(order.id);
    expect(await pdfKeysInR2()).toEqual([saved.pdfKey]);

    const res = await download(token);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="recibo.pdf"');
    const bytes = new Uint8Array(await res.arrayBuffer());
    const stored = await platform.files.get(saved.pdfKey ?? '');
    expect(bytes).toEqual(new Uint8Array((await stored?.arrayBuffer()) ?? new ArrayBuffer(0)));
    const { pages } = await readPdf(bytes);
    const text = pages.flatMap((p) => p.texts.map((t) => t.text)).join(' ');
    expect(text).not.toContain(WATERMARK_TEXT);
    expect(text).not.toContain(LOCKED_TEXT);
  });

  it('antes do pagamento e com token errado: o mesmo 404, nada no R2', async () => {
    const { token } = await pedido();

    const antes = await download(token);
    const errado = await download(generateToken());

    expect(antes.status).toBe(404);
    expect(errado.status).toBe(404);
    expect(await antes.text()).toBe(await errado.text());
    expect(await pdfKeysInR2()).toEqual([]);
  });

  it('R2 falha na entrega do webhook: 200 para o gateway, continua paid; o download entrega', async () => {
    const { token, order } = await pedido();
    failNextPut = new TypeError('R2 fora');

    expect((await webhook()).status).toBe(200);
    expect((await row(order.id)).status).toBe('paid');
    expect(await pdfKeysInR2()).toEqual([]);

    const res = await download(token);
    expect(res.status).toBe(200);
    const saved = await row(order.id);
    expect(saved.status).toBe('delivered');
    expect(await pdfKeysInR2()).toEqual([saved.pdfKey]);
  });

  it('download com R2 fora: 503 delivery_pending; a tentativa seguinte entrega', async () => {
    const { token, order } = await pedido('paid');
    failNextPut = new TypeError('R2 fora');

    const res = await download(token);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'delivery_pending' });
    expect((await row(order.id)).status).toBe('paid');
    expect((await download(token)).status).toBe(200);
  });

  it('corrida: duas entregas concorrentes deixam um PDF só no R2, o referenciado no D1', async () => {
    const { order } = await pedido('paid');
    const real = buildDeps(platform.env);

    const results = await Promise.all(
      Array.from({ length: 4 }, () => deliverOrder(order.id, real)),
    );

    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.deliveredNow)).toHaveLength(1);
    const saved = await row(order.id);
    expect(saved.status).toBe('delivered');
    expect(await pdfKeysInR2()).toEqual([saved.pdfKey]);
  });

  it('corrida webhook × download (pedido já pago): um PDF só, os dois downloads iguais', async () => {
    const { token, order } = await pedido('paid');
    const real = buildDeps(platform.env);

    const [, a, b] = await Promise.all([
      deliverOrder(order.id, real),
      download(token),
      download(token),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(new Uint8Array(await a.arrayBuffer())).toEqual(new Uint8Array(await b.arrayBuffer()));
    const saved = await row(order.id);
    expect(await pdfKeysInR2()).toEqual([saved.pdfKey]);
  });

  it('a limpeza de 30 dias apaga o PDF entregue no R2 e os dados no D1; depois, 404', async () => {
    const { token, order } = await pedido();
    expect((await webhook()).status).toBe(200);
    expect(await pdfKeysInR2()).toHaveLength(1);

    const result = await purgeExpiredOrders(
      {
        orders: new D1OrderRepository(db),
        files: new R2FileStorage(platform.files),
        clock: { now: () => new Date(Date.now() + RETENTION_DAYS * DAY_MS + 1000) },
      },
      { batchSize: 10, maxBatches: 1 },
    );

    expect(result.erased).toBe(1);
    expect(await pdfKeysInR2()).toEqual([]);
    const saved = await row(order.id);
    expect(saved.status).toBe('expired');
    expect(saved.pdfKey).toBeNull();
    expect(saved.formData).toBeNull();
    expect((await download(token)).status).toBe(404);
  });
  describe('lacunas auditadas', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Deps reais com o `put` do R2 segurado até as `n` entregas chegarem nele. */
    function depsComBarreiraNoPut(n: number): Deps {
      const base = buildDeps(platform.env);
      let chegaram = 0;
      let liberar: () => void = () => {};
      const todas = new Promise<void>((resolve) => (liberar = resolve));
      return {
        ...base,
        files: {
          put: async (key, data, type) => {
            chegaram++;
            if (chegaram === n) liberar();
            await todas;
            await base.files.put(key, data, type);
          },
          get: (key) => base.files.get(key),
          delete: (key) => base.files.delete(key),
        },
      };
    }

    it('corrida forçada: duas entregas gravam no R2 real, quem perde apaga o seu; sobra só o pdf_key', async () => {
      const { order } = await pedido('paid');
      const deps2 = depsComBarreiraNoPut(2);
      const chaves: string[] = [];
      const put = deps2.files.put;
      deps2.files.put = async (key, data, type) => {
        chaves.push(key);
        await put(key, data, type);
      };

      const [a, b] = await Promise.all([
        deliverOrder(order.id, deps2),
        deliverOrder(order.id, deps2),
      ]);

      expect(chaves).toHaveLength(2);
      expect(chaves[0]).not.toBe(chaves[1]);
      const saved = await row(order.id);
      expect(saved.status).toBe('delivered');
      expect(await pdfKeysInR2()).toEqual([saved.pdfKey]);
      expect(a).toMatchObject({ ok: true, order: { pdfKey: saved.pdfKey } });
      expect(b).toMatchObject({ ok: true, order: { pdfKey: saved.pdfKey } });
      expect([a, b].filter((r) => r.ok && r.deliveredNow)).toHaveLength(1);
    });

    it('D1 falha ao marcar delivered: o PDF gravado sai do R2 real, continua paid e o download entrega', async () => {
      const { token, order } = await pedido('paid');
      const quebrado = buildDeps(platform.env);
      vi.spyOn(quebrado.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1 fora'));

      const result = await deliverOrder(order.id, quebrado);

      expect(result).toMatchObject({ ok: false, stage: 'database' });
      expect((await row(order.id)).status).toBe('paid');
      expect(await pdfKeysInR2()).toEqual([]);
      expect((await download(token)).status).toBe(200);
      expect(await pdfKeysInR2()).toEqual([(await row(order.id)).pdfKey]);
    });

    it('fluxo real do cron: entrega → relógio no limite de 30 dias → scheduled() apaga o PDF do R2 e os dados do D1', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-04T12:00:00.000Z'));
      const { token, order } = await pedido();
      expect((await webhook()).status).toBe(200);
      const [chave] = await pdfKeysInR2();
      expect(chave).toBe((await row(order.id)).pdfKey);

      const cron = async () => {
        const tasks: Promise<unknown>[] = [];
        handleScheduled(platform.env, { waitUntil: (p) => void tasks.push(p) });
        await Promise.all(tasks);
      };

      vi.setSystemTime(new Date(order.expiresAt.getTime() - 1));
      await cron();
      expect(await pdfKeysInR2()).toEqual([chave]);
      expect((await row(order.id)).status).toBe('delivered');

      vi.setSystemTime(order.expiresAt);
      await cron();
      expect(await pdfKeysInR2()).toEqual([]);
      const apagado = await row(order.id);
      expect(apagado.status).toBe('expired');
      expect(apagado.pdfKey).toBeNull();
      expect(apagado.formData).toBeNull();
      expect(apagado.email).toBeNull();
      expect((await download(token)).status).toBe(404);
    });
  });
});
