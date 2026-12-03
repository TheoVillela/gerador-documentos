import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { orders, payments } from '../../src/db/schema';
import type { Order, OrderStatus } from '../../src/domain/orders';
import { createDb, type Db } from '../../src/infra/d1/db';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { createTestPlatform } from './helpers/d1';
import { AGORA, pedidoFicticio } from './helpers/fixtures';

const DIA_MS = 24 * 60 * 60 * 1000;
const ONTEM = new Date(AGORA.getTime() - DIA_MS);
const diasAtras = (n: number) => new Date(AGORA.getTime() - n * DIA_MS);

describe('D1OrderRepository (D1 real, em memória)', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let repo: D1OrderRepository;

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    repo = new D1OrderRepository(db);
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
  });

  /** Grava um pedido já num status qualquer (atalho de Arrange, sem passar pelas transições). */
  async function criarPedidoEm(status: OrderStatus, overrides: Partial<Order> = {}) {
    const pedido = await pedidoFicticio({ status, ...overrides });
    await repo.create(pedido);
    return pedido;
  }

  describe('create e buscas', () => {
    it('findById devolve o pedido gravado com todos os campos, inclusive datas e formData', async () => {
      const pedido = await pedidoFicticio();
      await repo.create(pedido);

      const lido = await repo.findById(pedido.id);

      expect(lido).toEqual(pedido);
      expect(lido?.createdAt).toBeInstanceOf(Date);
      expect(lido?.expiresAt.getTime()).toBe(pedido.expiresAt.getTime());
    });

    it('preserva email e pdfKey preenchidos na ida e volta', async () => {
      const pedido = await pedidoFicticio({ status: 'delivered', pdfKey: 'pdf/abc.pdf' });
      await repo.create(pedido);

      expect(await repo.findById(pedido.id)).toEqual(pedido);
    });

    it('preserva pedido sem e-mail (email null)', async () => {
      const pedido = await pedidoFicticio({ email: null });
      await repo.create(pedido);

      expect((await repo.findById(pedido.id))?.email).toBeNull();
    });

    it('findByTokenHash devolve o pedido dono do hash, e não outro', async () => {
      const pedido = await pedidoFicticio();
      await repo.create(pedido);
      await repo.create(await pedidoFicticio());

      const lido = await repo.findByTokenHash(pedido.tokenHash);

      expect(lido).toEqual(pedido);
    });

    it('preserva acentos, aspas e HTML do formData sem alterar nada', async () => {
      const pedido = await pedidoFicticio();
      await repo.create(pedido);

      const lido = await repo.findById(pedido.id);

      expect(lido?.formData?.observacao).toBe('Ação & "aspas" <b>não</b> é HTML — ç ã é');
    });

    it('findById de id inexistente devolve null', async () => {
      expect(await repo.findById(crypto.randomUUID())).toBeNull();
    });

    it('findByTokenHash de hash inexistente devolve null', async () => {
      await repo.create(await pedidoFicticio());

      expect(await repo.findByTokenHash('0'.repeat(64))).toBeNull();
    });
  });

  describe('markAwaitingPayment (draft → awaiting_payment)', () => {
    it('muda um pedido em draft para awaiting_payment e devolve true', async () => {
      const pedido = await criarPedidoEm('draft');

      const mudou = await repo.markAwaitingPayment(pedido.id);

      expect(mudou).toBe(true);
      expect((await repo.findById(pedido.id))?.status).toBe('awaiting_payment');
    });

    it('a segunda chamada devolve false (compare-and-set)', async () => {
      const pedido = await criarPedidoEm('draft');
      await repo.markAwaitingPayment(pedido.id);

      const mudou = await repo.markAwaitingPayment(pedido.id);

      expect(mudou).toBe(false);
      expect((await repo.findById(pedido.id))?.status).toBe('awaiting_payment');
    });

    it.each<OrderStatus>(['paid', 'delivered', 'expired'])(
      'devolve false e não mexe num pedido em %s',
      async (status) => {
        const pedido = await criarPedidoEm(status);

        const mudou = await repo.markAwaitingPayment(pedido.id);

        expect(mudou).toBe(false);
        expect((await repo.findById(pedido.id))?.status).toBe(status);
      },
    );

    it('devolve false para pedido inexistente', async () => {
      expect(await repo.markAwaitingPayment(crypto.randomUUID())).toBe(false);
    });

    it('só altera o pedido indicado', async () => {
      const alvo = await criarPedidoEm('draft');
      const outro = await criarPedidoEm('draft');

      await repo.markAwaitingPayment(alvo.id);

      expect((await repo.findById(outro.id))?.status).toBe('draft');
    });
  });

  describe('markDelivered (paid → delivered)', () => {
    it('muda um pedido pago para delivered, grava o pdfKey e devolve true', async () => {
      const pedido = await criarPedidoEm('paid');

      const mudou = await repo.markDelivered(pedido.id, `pdf/${pedido.id}.pdf`);

      expect(mudou).toBe(true);
      const lido = await repo.findById(pedido.id);
      expect(lido?.status).toBe('delivered');
      expect(lido?.pdfKey).toBe(`pdf/${pedido.id}.pdf`);
    });

    it('a segunda chamada devolve false e não troca o pdfKey', async () => {
      const pedido = await criarPedidoEm('paid');
      await repo.markDelivered(pedido.id, 'pdf/primeiro.pdf');

      const mudou = await repo.markDelivered(pedido.id, 'pdf/segundo.pdf');

      expect(mudou).toBe(false);
      expect((await repo.findById(pedido.id))?.pdfKey).toBe('pdf/primeiro.pdf');
    });

    it.each<OrderStatus>(['draft', 'awaiting_payment', 'expired'])(
      'devolve false para pedido em %s, sem gravar pdfKey',
      async (status) => {
        const pedido = await criarPedidoEm(status);

        const mudou = await repo.markDelivered(pedido.id, 'pdf/nao-deveria.pdf');

        expect(mudou).toBe(false);
        const lido = await repo.findById(pedido.id);
        expect(lido?.status).toBe(status);
        expect(lido?.pdfKey).toBeNull();
      },
    );
  });

  describe('listExpired', () => {
    it('lista só pedidos com expiresAt <= now (o instante exato já conta como vencido)', async () => {
      const vencido = await criarPedidoEm('draft', { expiresAt: ONTEM });
      const venceAgora = await criarPedidoEm('paid', { expiresAt: AGORA });
      await criarPedidoEm('draft', { expiresAt: new Date(AGORA.getTime() + 1) });

      const lista = await repo.listExpired(AGORA, 10);

      expect(lista.map((p) => p.id).sort()).toEqual([vencido.id, venceAgora.id].sort());
    });

    it('ignora pedidos vencidos que já não têm formData, email nem pdfKey', async () => {
      await criarPedidoEm('expired', {
        expiresAt: ONTEM,
        formData: null,
        email: null,
        pdfKey: null,
      });

      expect(await repo.listExpired(AGORA, 10)).toEqual([]);
    });

    it.each<[string, Partial<Order>]>([
      ['só formData', { email: null, pdfKey: null }],
      ['só email', { formData: null, pdfKey: null }],
      ['só pdfKey', { formData: null, email: null, pdfKey: 'pdf/x.pdf' }],
    ])('inclui pedido vencido que ainda tem %s', async (_, campos) => {
      const pedido = await criarPedidoEm('delivered', { expiresAt: ONTEM, ...campos });

      const lista = await repo.listExpired(AGORA, 10);

      expect(lista.map((p) => p.id)).toEqual([pedido.id]);
    });

    it('devolve só id e pdfKey, sem dados pessoais', async () => {
      const pedido = await criarPedidoEm('delivered', { expiresAt: ONTEM, pdfKey: 'pdf/abc.pdf' });

      const lista = await repo.listExpired(AGORA, 10);

      expect(lista).toEqual([{ id: pedido.id, pdfKey: 'pdf/abc.pdf' }]);
      expect(Object.keys(lista[0]).sort()).toEqual(['id', 'pdfKey']);
    });

    it('ordena do que venceu primeiro para o mais recente', async () => {
      const recente = await criarPedidoEm('draft', { expiresAt: diasAtras(1) });
      const antigo = await criarPedidoEm('draft', { expiresAt: diasAtras(3) });
      const meio = await criarPedidoEm('draft', { expiresAt: diasAtras(2) });

      const lista = await repo.listExpired(AGORA, 10);

      expect(lista.map((p) => p.id)).toEqual([antigo.id, meio.id, recente.id]);
    });

    it('respeita o limit, devolvendo os mais antigos primeiro', async () => {
      const ids: string[] = [];
      for (let dias = 5; dias >= 1; dias--) {
        ids.push((await criarPedidoEm('draft', { expiresAt: diasAtras(dias) })).id);
      }

      const lista = await repo.listExpired(AGORA, 2);

      expect(lista.map((p) => p.id)).toEqual(ids.slice(0, 2));
    });

    it('com banco vazio devolve lista vazia', async () => {
      expect(await repo.listExpired(AGORA, 10)).toEqual([]);
    });
  });

  describe('erasePersonalData', () => {
    it('zera formData, email e pdfKey e marca o pedido como expired', async () => {
      const pedido = await criarPedidoEm('delivered', { pdfKey: 'pdf/abc.pdf' });

      await repo.erasePersonalData(pedido.id, pedido.pdfKey);

      expect(await repo.findById(pedido.id)).toMatchObject({
        formData: null,
        email: null,
        pdfKey: null,
        status: 'expired',
      });
    });

    it('mantém os campos que não são dados pessoais (hash, template, preço, datas)', async () => {
      const pedido = await criarPedidoEm('delivered', { pdfKey: 'pdf/abc.pdf' });

      await repo.erasePersonalData(pedido.id, pedido.pdfKey);

      expect(await repo.findById(pedido.id)).toMatchObject({
        tokenHash: pedido.tokenHash,
        templateId: pedido.templateId,
        templateVersion: pedido.templateVersion,
        priceCents: pedido.priceCents,
        createdAt: pedido.createdAt,
        expiresAt: pedido.expiresAt,
      });
    });

    it('depois de apagado, o pedido sai do listExpired', async () => {
      const pedido = await criarPedidoEm('delivered', { expiresAt: ONTEM, pdfKey: 'pdf/abc.pdf' });
      expect(await repo.listExpired(AGORA, 10)).toHaveLength(1);

      await repo.erasePersonalData(pedido.id, pedido.pdfKey);

      expect(await repo.listExpired(AGORA, 10)).toEqual([]);
    });

    it('não mexe nos outros pedidos', async () => {
      const alvo = await criarPedidoEm('delivered');
      const outro = await criarPedidoEm('delivered', { pdfKey: 'pdf/outro.pdf' });

      await repo.erasePersonalData(alvo.id, alvo.pdfKey);

      expect(await repo.findById(outro.id)).toEqual(outro);
    });

    it('devolve true quando apaga (pdfKey esperado confere)', async () => {
      const pedido = await criarPedidoEm('delivered', { pdfKey: 'pdf/abc.pdf' });

      const apagou = await repo.erasePersonalData(pedido.id, 'pdf/abc.pdf');

      expect(apagou).toBe(true);
    });

    it('com pdfKey esperado null, apaga pedido que não tem PDF e devolve true', async () => {
      const pedido = await criarPedidoEm('awaiting_payment', { pdfKey: null });

      const apagou = await repo.erasePersonalData(pedido.id, null);

      expect(apagou).toBe(true);
      expect(await repo.findById(pedido.id)).toMatchObject({
        formData: null,
        email: null,
        status: 'expired',
      });
    });

    it('devolve false e não apaga nada se o PDF foi gravado depois do listExpired (corrida com markDelivered)', async () => {
      const pedido = await criarPedidoEm('paid', { expiresAt: ONTEM });
      const [lido] = await repo.listExpired(AGORA, 10); // cron lê pdfKey null
      await repo.markDelivered(pedido.id, 'pdf/gravado-depois.pdf'); // entrega no meio

      const apagou = await repo.erasePersonalData(lido.id, lido.pdfKey);

      expect(apagou).toBe(false);
      expect(await repo.findById(pedido.id)).toMatchObject({
        formData: pedido.formData,
        email: pedido.email,
        pdfKey: 'pdf/gravado-depois.pdf',
        status: 'delivered',
      });
    });

    it('devolve false e não apaga nada se o pdfKey esperado é outro', async () => {
      const pedido = await criarPedidoEm('delivered', { pdfKey: 'pdf/atual.pdf' });

      const apagou = await repo.erasePersonalData(pedido.id, 'pdf/antigo.pdf');

      expect(apagou).toBe(false);
      expect(await repo.findById(pedido.id)).toEqual(pedido);
    });

    it('com pdfKey esperado null, devolve false se o pedido tem PDF', async () => {
      const pedido = await criarPedidoEm('delivered', { pdfKey: 'pdf/atual.pdf' });

      const apagou = await repo.erasePersonalData(pedido.id, null);

      expect(apagou).toBe(false);
      expect(await repo.findById(pedido.id)).toEqual(pedido);
    });

    it('devolve false para pedido inexistente', async () => {
      expect(await repo.erasePersonalData(crypto.randomUUID(), null)).toBe(false);
    });
  });
});
