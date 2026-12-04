import { describe, expect, it, vi } from 'vitest';
import {
  newDraftOrder,
  ORDER_STATUSES,
  RETENTION_DAYS,
  UNPAID_RETENTION_HOURS,
  type Order,
} from '../../../../src/domain/orders';
import { LOCKED_TEXT, WATERMARK_TEXT } from '../../../../src/domain/pdf';
import type { DocumentTemplate, TemplateCatalog } from '../../../../src/domain/templates';
import { generateToken, hashToken } from '../../../../src/domain/token';
import { deliverOrder, PDF_KEY_PREFIX } from '../../../../src/domain/use-cases/deliver-order';
import { recibo } from '../../../../src/templates/recibo';
import { createRegistry } from '../../../../src/templates/registry';
import { CPF_RECEBEDOR_MASCARA, reciboFormData, reciboV2 } from '../../../helpers/order-fixtures';
import { FakeClock } from '../../helpers/fake-clock';
import { InMemoryFileStorage } from '../../helpers/in-memory-file-storage';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { bodyTexts, encodingsOf, everythingInPdf, readPdf } from '../../helpers/pdf-reader';
import { readableText } from '../../helpers/template-pdf';

const CRIADO_EM = new Date('2026-12-03T15:00:00.000Z');
const ENTREGUE_EM = new Date('2026-12-03T15:05:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function setup(overrides: Partial<Order> = {}) {
  const orders = new InMemoryOrderRepository();
  const files = new InMemoryFileStorage();
  const clock = new FakeClock(ENTREGUE_EM);
  const v1 = { ...recibo, generate: vi.fn(recibo.generate) };
  const v2 = { ...reciboV2, generate: vi.fn(reciboV2.generate) };
  const templates: TemplateCatalog = {
    latest: () => v2,
    get: (id, version) => (id === 'recibo' ? ({ 1: v1, 2: v2 }[version] ?? null) : null),
  };
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: 'hash-ficticio',
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: CRIADO_EM,
    }),
    status: 'paid',
    ...overrides,
  };
  orders.seed(order);
  const deps = { orders, files, clock, templates };
  return { orders, files, clock, v1, v2, order, deps };
}

describe('deliverOrder', () => {
  it('paid → delivered: gera com a versão gravada, preview: false e a data da entrega', async () => {
    const t = setup();

    const result = await deliverOrder(t.order.id, t.deps);

    expect(result.ok).toBe(true);
    expect(t.v1.generate).toHaveBeenCalledWith(t.order.formData, {
      preview: false,
      createdAt: ENTREGUE_EM,
    });
    expect(t.v2.generate).not.toHaveBeenCalled();
    const saved = await t.orders.findById(t.order.id);
    expect(saved?.status).toBe('delivered');
    expect(result).toEqual({
      ok: true,
      order: saved,
      deliveredNow: true,
      orphanCleanupFailed: false,
    });
  });

  it("o PDF guardado é o final: sem marca d'água nem caixa bloqueada, com o trecho pago", async () => {
    const t = setup();

    await deliverOrder(t.order.id, t.deps);

    const [key] = t.files.keys();
    const stored = t.files.objects.get(key ?? '');
    expect(stored?.contentType).toBe('application/pdf');
    const bytes = stored?.data ?? new Uint8Array();
    const { pages } = await readPdf(bytes);
    const text = pages.flatMap((p) => p.texts.map((x) => x.text)).join(' ');
    expect(text).not.toContain(WATERMARK_TEXT);
    expect(text).not.toContain(LOCKED_TEXT);
    // O que a prévia bloqueia (assinatura de quem recebe) está no final.
    const body = pages.flatMap((p) => bodyTexts(p).map((x) => x.text)).join(' ');
    expect(body).toContain('Zzqrecebedora');
    const dump = await everythingInPdf(bytes);
    expect(encodingsOf(CPF_RECEBEDOR_MASCARA).some((e) => dump.includes(e))).toBe(true);
  });

  it('chave pdf/<uuid aleatório>, nunca o id do pedido; duas entregas, duas chaves', async () => {
    const a = setup();
    const b = setup();

    await deliverOrder(a.order.id, a.deps);
    await deliverOrder(b.order.id, b.deps);

    const keyA = (await a.orders.findById(a.order.id))?.pdfKey ?? '';
    const keyB = (await b.orders.findById(b.order.id))?.pdfKey ?? '';
    expect(keyA.startsWith(PDF_KEY_PREFIX)).toBe(true);
    expect(keyA.slice(PDF_KEY_PREFIX.length)).toMatch(UUID);
    expect(keyA).not.toContain(a.order.id);
    expect(keyA).not.toBe(keyB);
    expect(a.files.keys()).toEqual([keyA]);
  });

  it('usa o gerador de id injetado', async () => {
    const t = setup();

    await deliverOrder(t.order.id, { ...t.deps, newObjectId: () => 'id-fixo' });

    expect((await t.orders.findById(t.order.id))?.pdfKey).toBe('pdf/id-fixo');
  });

  it('delivered: idempotente, devolve o pedido sem gerar nem gravar de novo', async () => {
    const t = setup({ status: 'delivered', pdfKey: 'pdf/ja-existe' });

    const result = await deliverOrder(t.order.id, t.deps);

    expect(result).toMatchObject({ ok: true, deliveredNow: false });
    expect(t.v1.generate).not.toHaveBeenCalled();
    expect(t.files.putCalls).toEqual([]);
  });

  it.each(ORDER_STATUSES.filter((s) => s !== 'paid' && s !== 'delivered'))(
    'status %s: not_deliverable, nada gerado',
    async (status) => {
      const t = setup({ status });

      expect(await deliverOrder(t.order.id, t.deps)).toEqual({
        ok: false,
        error: 'not_deliverable',
      });
      expect(t.v1.generate).not.toHaveBeenCalled();
      expect(t.files.putCalls).toEqual([]);
    },
  );

  it('pedido inexistente: not_deliverable', async () => {
    const t = setup();
    expect(await deliverOrder(crypto.randomUUID(), t.deps)).toEqual({
      ok: false,
      error: 'not_deliverable',
    });
  });

  it('vencido (30 dias) ou com dados apagados: not_deliverable', async () => {
    const vencido = setup();
    vencido.clock.set(new Date(CRIADO_EM.getTime() + RETENTION_DAYS * DAY_MS));
    expect(await deliverOrder(vencido.order.id, vencido.deps)).toMatchObject({ ok: false });

    const apagado = setup({ formData: null });
    expect(await deliverOrder(apagado.order.id, apagado.deps)).toMatchObject({ ok: false });
    expect(apagado.files.putCalls).toEqual([]);
  });

  it('pago há mais de 48 h (prazo de não pago não se aplica): entrega', async () => {
    const t = setup();
    t.clock.set(new Date(CRIADO_EM.getTime() + (UNPAID_RETENTION_HOURS + 1) * HOUR_MS));

    expect(await deliverOrder(t.order.id, t.deps)).toMatchObject({ ok: true });
  });

  describe('falhas: o pedido continua paid e a tentativa seguinte entrega', () => {
    it('geração falha (template lança)', async () => {
      const t = setup();
      const err = new Error('Zzqpagador');
      err.name = 'PdfTooLongError';
      t.v1.generate.mockRejectedValueOnce(err);

      const result = await deliverOrder(t.order.id, t.deps);

      expect(result).toEqual({
        ok: false,
        error: 'delivery_failed',
        stage: 'generate',
        orderId: t.order.id,
        cause: err,
        orphanCleanupFailed: false,
      });
      expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
      expect(t.files.putCalls).toEqual([]);

      expect(await deliverOrder(t.order.id, t.deps)).toMatchObject({ ok: true });
      expect((await t.orders.findById(t.order.id))?.status).toBe('delivered');
    });

    it('versão gravada sumiu do registro: generate', async () => {
      const t = setup({ templateVersion: 7 });

      expect(await deliverOrder(t.order.id, t.deps)).toMatchObject({
        ok: false,
        stage: 'generate',
      });
      expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
    });

    it('storage falha no put', async () => {
      const t = setup();
      t.files.failOnPut = new TypeError('R2 fora');

      expect(await deliverOrder(t.order.id, t.deps)).toMatchObject({
        ok: false,
        error: 'delivery_failed',
        stage: 'storage',
      });
      expect((await t.orders.findById(t.order.id))?.status).toBe('paid');

      t.files.failOnPut = null;
      expect(await deliverOrder(t.order.id, t.deps)).toMatchObject({ ok: true });
      expect(t.files.keys()).toHaveLength(1);
    });

    it('banco falha no markDelivered e o PDF não pôde ser apagado: falha sinaliza o órfão', async () => {
      const t = setup();
      vi.spyOn(t.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1'));
      t.files.failOnDelete = new Error('R2 fora');

      expect(await deliverOrder(t.order.id, t.deps)).toMatchObject({
        ok: false,
        error: 'delivery_failed',
        stage: 'database',
        orphanCleanupFailed: true,
      });
      expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
    });

    it('banco falha no markDelivered: apaga o PDF gravado (sem órfão)', async () => {
      const t = setup();
      vi.spyOn(t.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1'));

      expect(await deliverOrder(t.order.id, t.deps)).toMatchObject({
        ok: false,
        stage: 'database',
      });
      expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
      expect(t.files.keys()).toEqual([]);
    });
  });

  describe('corrida (webhook e download ao mesmo tempo)', () => {
    it('duas entregas concorrentes: um PDF só, referenciado pelo pedido, nenhum órfão', async () => {
      const t = setup();
      // As duas leem `paid` e chegam ao put antes de qualquer uma marcar.
      let arrived = 0;
      let release: () => void = () => {};
      const bothAtPut = new Promise<void>((resolve) => (release = resolve));
      t.files.beforePut = async () => {
        arrived++;
        if (arrived === 2) release();
        await bothAtPut;
      };

      const [a, b] = await Promise.all([
        deliverOrder(t.order.id, t.deps),
        deliverOrder(t.order.id, t.deps),
      ]);

      const saved = await t.orders.findById(t.order.id);
      expect(saved?.status).toBe('delivered');
      expect(t.files.putCalls).toHaveLength(2);
      expect(t.files.keys()).toEqual([saved?.pdfKey]);
      // As duas devolvem o mesmo pedido entregue; só uma diz que entregou agora.
      expect(a).toMatchObject({ ok: true, order: { pdfKey: saved?.pdfKey } });
      expect(b).toMatchObject({ ok: true, order: { pdfKey: saved?.pdfKey } });
      expect([a, b].filter((r) => r.ok && r.deliveredNow)).toHaveLength(1);
    });

    it('perdeu a corrida e não conseguiu apagar: ok com orphanCleanupFailed', async () => {
      const t = setup();
      t.files.beforePut = async () => {
        // Outra entrega marca no meio da nossa.
        await t.orders.markDelivered(t.order.id, 'pdf/outra');
      };
      t.files.failOnDelete = new Error('R2 fora');

      const result = await deliverOrder(t.order.id, t.deps);

      expect(result).toMatchObject({
        ok: true,
        deliveredNow: false,
        orphanCleanupFailed: true,
        order: { pdfKey: 'pdf/outra' },
      });
    });

    it('o pedido mudou para outro status no meio (ex.: limpeza): apaga o PDF, order_changed', async () => {
      const t = setup();
      t.files.beforePut = async () => {
        await t.orders.erasePersonalData({ id: t.order.id, status: 'paid', pdfKey: null });
      };

      expect(await deliverOrder(t.order.id, t.deps)).toEqual({
        ok: false,
        error: 'order_changed',
        orderId: t.order.id,
        orphanCleanupFailed: false,
      });
      expect(t.files.keys()).toEqual([]);
    });

    it('o pedido mudou no meio e o PDF não pôde ser apagado: order_changed sinaliza o órfão', async () => {
      const t = setup();
      t.files.beforePut = async () => {
        await t.orders.erasePersonalData({ id: t.order.id, status: 'paid', pdfKey: null });
      };
      t.files.failOnDelete = new Error('R2 fora');

      expect(await deliverOrder(t.order.id, t.deps)).toEqual({
        ok: false,
        error: 'order_changed',
        orderId: t.order.id,
        orphanCleanupFailed: true,
      });
    });
  });
});

describe('deliverOrder: conteúdo do PDF final', () => {
  it('acentos e caracteres especiais do formulário saem corretos no PDF final', async () => {
    const t = setup({
      formData: reciboFormData({
        receiverName: 'Zzqrecebedora Conceição Ávila Lúcia',
        description: 'serviço de manutenção (elétrica) - nº 12; 50% à vista & "saldo"',
        city: 'São João',
      }),
    });

    await deliverOrder(t.order.id, t.deps);

    const [key] = t.files.keys();
    const { pages } = await readPdf(t.files.objects.get(key ?? '')?.data ?? new Uint8Array());
    const text = readableText(pages);
    expect(text).toContain('Zzqrecebedora Conceição Ávila Lúcia');
    expect(text).toContain('serviço de manutenção (elétrica) - nº 12; 50% à vista & "saldo"');
    expect(text).toContain('São João');
  });

  it('com versão mais nova no registro real, o PDF final sai do texto da versão gravada', async () => {
    // v2 com texto diferente: prova pelo conteúdo do PDF, não só pela chamada do mock.
    const reciboV2ComOutroTexto: DocumentTemplate = {
      ...reciboV2,
      generate: (data, options) =>
        recibo.generate(
          typeof data === 'object' && data !== null
            ? { ...data, description: 'texto exclusivo da versao dois' }
            : data,
          options,
        ),
    };
    const registro = createRegistry([recibo, reciboV2ComOutroTexto]);
    const v1 = setup({ templateVersion: 1 });
    const v2 = setup({ templateVersion: 2 });

    await deliverOrder(v1.order.id, { ...v1.deps, templates: registro });
    await deliverOrder(v2.order.id, { ...v2.deps, templates: registro });

    const textoDe = async (files: InMemoryFileStorage) =>
      readableText(
        (await readPdf(files.objects.get(files.keys()[0] ?? '')?.data ?? new Uint8Array())).pages,
      );
    const textoV1 = await textoDe(v1.files);
    expect(registro.latest('recibo')?.meta.version).toBe(2);
    expect(textoV1).toContain('zzqdescricao');
    expect(textoV1).not.toContain('versao dois');
    expect(await textoDe(v2.files)).toContain('texto exclusivo da versao dois');
  });
});

describe('deliverOrder: chave do PDF (propriedade)', () => {
  it('em 50 entregas: chaves únicas pdf/<uuid v4>, sem id do pedido, token nem hash do token', async () => {
    const vistos = new Set<string>();

    for (let i = 0; i < 50; i++) {
      const token = generateToken();
      const tokenHash = await hashToken(token);
      const t = setup({ tokenHash });

      await deliverOrder(t.order.id, t.deps);

      const key = (await t.orders.findById(t.order.id))?.pdfKey ?? '';
      expect(key).toMatch(new RegExp(`^${PDF_KEY_PREFIX}`));
      expect(key.slice(PDF_KEY_PREFIX.length)).toMatch(UUID);
      expect(key).not.toContain(t.order.id);
      expect(key).not.toContain(token);
      expect(key).not.toContain(tokenHash);
      vistos.add(key);
    }

    expect(vistos.size).toBe(50);
  });
});

describe('deliverOrder: falha no banco ao marcar', () => {
  it('markDelivered falha: continua paid, sem órfão, e a tentativa seguinte entrega um PDF só', async () => {
    const t = setup();
    vi.spyOn(t.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1 fora'));

    const primeira = await deliverOrder(t.order.id, t.deps);
    const segunda = await deliverOrder(t.order.id, t.deps);

    expect(primeira).toMatchObject({ ok: false, error: 'delivery_failed', stage: 'database' });
    expect(segunda).toMatchObject({ ok: true, deliveredNow: true });
    const saved = await t.orders.findById(t.order.id);
    expect(saved?.status).toBe('delivered');
    expect(t.files.keys()).toEqual([saved?.pdfKey]);
  });

  it('markDelivered falha antes de mudar o status: o PDF apagado é exatamente o que foi gravado', async () => {
    const t = setup();
    vi.spyOn(t.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1 fora'));

    await deliverOrder(t.order.id, t.deps);

    expect(t.files.deleteCalls).toEqual(t.files.putCalls);
    expect(t.files.putCalls).toHaveLength(1);
  });

  it('geração falha: nada é gravado nem apagado no storage', async () => {
    const t = setup();
    t.v1.generate.mockRejectedValueOnce(new Error('falhou'));

    await deliverOrder(t.order.id, t.deps);

    expect(t.files.putCalls).toEqual([]);
    expect(t.files.deleteCalls).toEqual([]);
  });

  it('put falha: nenhum objeto fica no storage', async () => {
    const t = setup();
    t.files.failOnPut = new Error('R2 fora');

    await deliverOrder(t.order.id, t.deps);

    expect(t.files.keys()).toEqual([]);
  });
});
