import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { orders, payments } from '../../src/db/schema';
import type { OrderStatus } from '../../src/domain/orders';
import { createDb, type Db } from '../../src/infra/d1/db';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { D1PaymentRepository } from '../../src/infra/d1/payment-repository';
import { createTestPlatform } from './helpers/d1';
import { AGORA, pagamentoFicticio, pedidoFicticio } from './helpers/fixtures';

const PAGO_EM = new Date('2026-12-02T12:05:30.123Z');

describe('D1PaymentRepository (D1 real, em memória)', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let ordersRepo: D1OrderRepository;
  let repo: D1PaymentRepository;

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    ordersRepo = new D1OrderRepository(db);
    repo = new D1PaymentRepository(db);
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
  });

  /** Pedido num status qualquer + pagamento `pending` ligado a ele. */
  async function pedidoComPagamento(status: OrderStatus = 'awaiting_payment') {
    const pedido = await pedidoFicticio({ status });
    await ordersRepo.create(pedido);
    const pagamento = pagamentoFicticio(pedido.id);
    await repo.create(pagamento);
    return { pedido, pagamento };
  }

  const statusDoPedido = async (id: string) => (await ordersRepo.findById(id))?.status;
  const pagamentoPorRef = (ref: string) => repo.findByProviderRef(ref);

  describe('createIfNew', () => {
    it('grava e devolve true, com os dados do Pix', async () => {
      const pedido = await pedidoFicticio({ status: 'awaiting_payment' });
      await ordersRepo.create(pedido);
      const pagamento = pagamentoFicticio(pedido.id);

      expect(await repo.createIfNew(pagamento)).toBe(true);
      expect(await repo.findByProviderRef(pagamento.providerRef)).toEqual(pagamento);
    });

    it('mesmo providerRef de novo: devolve false e mantém o primeiro (sem lançar)', async () => {
      const { pedido, pagamento } = await pedidoComPagamento();
      const repetido = pagamentoFicticio(pedido.id, {
        providerRef: pagamento.providerRef,
        pixCopyPaste: 'outro-codigo',
      });

      expect(await repo.createIfNew(repetido)).toBe(false);
      expect(await repo.findByProviderRef(pagamento.providerRef)).toEqual(pagamento);
      expect(await repo.listByOrderId(pedido.id)).toHaveLength(1);
    });

    it('duas gravações simultâneas da mesma cobrança: só uma grava', async () => {
      const pedido = await pedidoFicticio({ status: 'awaiting_payment' });
      await ordersRepo.create(pedido);
      const a = pagamentoFicticio(pedido.id, { providerRef: 'ORDCORRIDA' });
      const b = pagamentoFicticio(pedido.id, { providerRef: 'ORDCORRIDA' });

      const resultados = await Promise.all([repo.createIfNew(a), repo.createIfNew(b)]);

      expect(resultados.sort()).toEqual([false, true]);
      expect(await repo.listByOrderId(pedido.id)).toHaveLength(1);
    });

    it('id repetido com providerRef novo continua sendo erro (não é a corrida esperada)', async () => {
      const { pedido, pagamento } = await pedidoComPagamento();

      await expect(
        repo.createIfNew(pagamentoFicticio(pedido.id, { id: pagamento.id })),
      ).rejects.toThrow();
    });
  });

  describe('listByOrderId', () => {
    it('devolve os pagamentos do pedido do mais antigo para o mais novo', async () => {
      const pedido = await pedidoFicticio({ status: 'awaiting_payment' });
      await ordersRepo.create(pedido);
      const novo = pagamentoFicticio(pedido.id, {
        createdAt: new Date(AGORA.getTime() + 31 * 60 * 1000),
      });
      const antigo = pagamentoFicticio(pedido.id, { status: 'failed' });
      await repo.create(novo);
      await repo.create(antigo);

      expect(await repo.listByOrderId(pedido.id)).toEqual([antigo, novo]);
    });

    it('não traz pagamentos de outro pedido', async () => {
      const { pedido } = await pedidoComPagamento();
      await pedidoComPagamento();

      const lista = await repo.listByOrderId(pedido.id);

      expect(lista).toHaveLength(1);
      expect(lista[0].orderId).toBe(pedido.id);
    });

    it('pedido sem pagamento: lista vazia', async () => {
      const pedido = await pedidoFicticio();
      await ordersRepo.create(pedido);

      expect(await repo.listByOrderId(pedido.id)).toEqual([]);
    });

    it('preserva registro sem dados do Pix (null)', async () => {
      const pedido = await pedidoFicticio({ status: 'awaiting_payment' });
      await ordersRepo.create(pedido);
      const semPix = pagamentoFicticio(pedido.id, {
        pixCopyPaste: null,
        pixQrPngBase64: null,
        pixExpiresAt: null,
      });
      await repo.create(semPix);

      expect(await repo.listByOrderId(pedido.id)).toEqual([semPix]);
    });
  });

  describe('create e findByProviderRef', () => {
    it('devolve o pagamento gravado com todos os campos', async () => {
      const { pagamento } = await pedidoComPagamento();

      expect(await repo.findByProviderRef(pagamento.providerRef)).toEqual(pagamento);
    });

    it('preserva paidAt preenchido na ida e volta', async () => {
      const pedido = await pedidoFicticio({ status: 'paid' });
      await ordersRepo.create(pedido);
      const pagamento = pagamentoFicticio(pedido.id, { status: 'paid', paidAt: PAGO_EM });
      await repo.create(pagamento);

      expect(await repo.findByProviderRef(pagamento.providerRef)).toEqual(pagamento);
    });

    it('providerRef inexistente devolve null', async () => {
      await pedidoComPagamento();

      expect(await repo.findByProviderRef('pix-nao-existe')).toBeNull();
    });
  });

  describe('confirmPayment', () => {
    it("pedido aguardando pagamento: devolve 'confirmed'", async () => {
      const { pagamento } = await pedidoComPagamento('awaiting_payment');

      expect(await repo.confirmPayment(pagamento.providerRef, PAGO_EM)).toBe('confirmed');
    });

    it('confirmado: o pagamento vai para paid com o paidAt informado', async () => {
      const { pagamento } = await pedidoComPagamento('awaiting_payment');

      await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

      const lido = await pagamentoPorRef(pagamento.providerRef);
      expect(lido?.status).toBe('paid');
      expect(lido?.paidAt).toEqual(PAGO_EM);
    });

    it('confirmado: o pedido vai para paid', async () => {
      const { pedido, pagamento } = await pedidoComPagamento('awaiting_payment');

      await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

      expect(await statusDoPedido(pedido.id)).toBe('paid');
    });

    it("webhook repetido (mesmo providerRef): a segunda chamada devolve 'already_processed'", async () => {
      const { pagamento } = await pedidoComPagamento('awaiting_payment');
      await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

      const resultado = await repo.confirmPayment(pagamento.providerRef, AGORA);

      expect(resultado).toBe('already_processed');
    });

    it('webhook repetido não sobrescreve o paidAt da primeira confirmação', async () => {
      const { pagamento } = await pedidoComPagamento('awaiting_payment');
      await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

      await repo.confirmPayment(pagamento.providerRef, new Date('2026-12-03T00:00:00.000Z'));

      expect((await pagamentoPorRef(pagamento.providerRef))?.paidAt).toEqual(PAGO_EM);
    });

    it('webhook repetido depois da entrega não volta o pedido para paid', async () => {
      const { pedido, pagamento } = await pedidoComPagamento('awaiting_payment');
      await repo.confirmPayment(pagamento.providerRef, PAGO_EM);
      await ordersRepo.markDelivered(pedido.id, 'pdf/abc.pdf');

      const resultado = await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

      expect(resultado).toBe('already_processed');
      expect(await statusDoPedido(pedido.id)).toBe('delivered');
    });

    describe('preço do pedido diferente do valor do pagamento (defesa em profundidade)', () => {
      async function pedidoComPrecoDivergente(status: OrderStatus = 'awaiting_payment') {
        const pedido = await pedidoFicticio({ status, priceCents: 1990 });
        await ordersRepo.create(pedido);
        const pagamento = pagamentoFicticio(pedido.id, { amountCents: 1490 });
        await repo.create(pagamento);
        return { pedido, pagamento };
      }

      it("devolve 'price_mismatch' e NÃO libera o pedido", async () => {
        const { pedido, pagamento } = await pedidoComPrecoDivergente();

        expect(await repo.confirmPayment(pagamento.providerRef, PAGO_EM)).toBe('price_mismatch');
        expect(await statusDoPedido(pedido.id)).toBe('awaiting_payment');
      });

      it('o pagamento vai para paid mesmo assim (o dinheiro entrou: estorno manual)', async () => {
        const { pagamento } = await pedidoComPrecoDivergente();

        await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

        expect((await pagamentoPorRef(pagamento.providerRef))?.status).toBe('paid');
      });

      it("repetido depois: 'already_processed', pedido continua sem liberar", async () => {
        const { pedido, pagamento } = await pedidoComPrecoDivergente();
        await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

        expect(await repo.confirmPayment(pagamento.providerRef, PAGO_EM)).toBe('already_processed');
        expect(await statusDoPedido(pedido.id)).toBe('awaiting_payment');
      });

      it("pedido expired com preço divergente: 'order_not_payable' (o status manda)", async () => {
        const { pagamento } = await pedidoComPrecoDivergente('expired');

        expect(await repo.confirmPayment(pagamento.providerRef, PAGO_EM)).toBe('order_not_payable');
      });

      it('não afeta outro pedido com preço igual', async () => {
        await pedidoComPrecoDivergente();
        const { pedido, pagamento } = await pedidoComPagamento('awaiting_payment');

        expect(await repo.confirmPayment(pagamento.providerRef, PAGO_EM)).toBe('confirmed');
        expect(await statusDoPedido(pedido.id)).toBe('paid');
      });
    });

    it("providerRef desconhecido devolve 'unknown_payment' e não altera nada", async () => {
      const { pedido, pagamento } = await pedidoComPagamento('awaiting_payment');

      const resultado = await repo.confirmPayment('pix-desconhecido', PAGO_EM);

      expect(resultado).toBe('unknown_payment');
      expect(await statusDoPedido(pedido.id)).toBe('awaiting_payment');
      expect(await pagamentoPorRef(pagamento.providerRef)).toEqual(pagamento);
    });

    it.each(['failed', 'refunded'] as const)(
      "pagamento %s: devolve 'payment_not_pending' e não muda pagamento nem pedido",
      async (statusPagamento) => {
        const pedido = await pedidoFicticio({ status: 'awaiting_payment' });
        await ordersRepo.create(pedido);
        const pagamento = pagamentoFicticio(pedido.id, { status: statusPagamento });
        await repo.create(pagamento);

        const resultado = await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

        expect(resultado).toBe('payment_not_pending');
        expect(await pagamentoPorRef(pagamento.providerRef)).toEqual(pagamento);
        expect(await statusDoPedido(pedido.id)).toBe('awaiting_payment');
      },
    );

    it.each<OrderStatus>(['draft', 'expired'])(
      "pedido em %s: devolve 'order_not_payable'",
      async (status) => {
        const { pagamento } = await pedidoComPagamento(status);

        expect(await repo.confirmPayment(pagamento.providerRef, PAGO_EM)).toBe('order_not_payable');
      },
    );

    it.each<OrderStatus>(['draft', 'expired'])(
      'pedido em %s: o pagamento fica paid (o dinheiro entrou) e o pedido não muda',
      async (status) => {
        const { pedido, pagamento } = await pedidoComPagamento(status);

        await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

        const lido = await pagamentoPorRef(pagamento.providerRef);
        expect(lido?.status).toBe('paid');
        expect(lido?.paidAt).toEqual(PAGO_EM);
        expect(await statusDoPedido(pedido.id)).toBe(status);
      },
    );

    it('confirmar o pagamento de um pedido não mexe em outro pedido nem em outro pagamento', async () => {
      const a = await pedidoComPagamento('awaiting_payment');
      const b = await pedidoComPagamento('awaiting_payment');

      await repo.confirmPayment(a.pagamento.providerRef, PAGO_EM);

      expect(await statusDoPedido(b.pedido.id)).toBe('awaiting_payment');
      expect(await pagamentoPorRef(b.pagamento.providerRef)).toEqual(b.pagamento);
    });

    it('com outro pagamento já pago no banco, um pedido diferente ainda é confirmado normalmente', async () => {
      const a = await pedidoComPagamento('awaiting_payment');
      const b = await pedidoComPagamento('awaiting_payment');
      await repo.confirmPayment(a.pagamento.providerRef, PAGO_EM);

      const resultado = await repo.confirmPayment(b.pagamento.providerRef, PAGO_EM);

      expect(resultado).toBe('confirmed');
      expect(await statusDoPedido(b.pedido.id)).toBe('paid');
    });

    it("duas confirmações concorrentes do mesmo providerRef: uma 'confirmed' e uma 'already_processed'", async () => {
      const { pedido, pagamento } = await pedidoComPagamento('awaiting_payment');

      const resultados = await Promise.all([
        repo.confirmPayment(pagamento.providerRef, PAGO_EM),
        repo.confirmPayment(pagamento.providerRef, PAGO_EM),
      ]);

      expect(resultados.sort()).toEqual(['already_processed', 'confirmed']);
      expect(await statusDoPedido(pedido.id)).toBe('paid');
    });

    // Regressão (achado na T03): o pedido virou awaiting_payment depois de um
    // 'order_not_payable'; um webhook repetido não pode mudar o pedido em silêncio.
    it("webhook repetido que devolve 'already_processed' não muda o status do pedido", async () => {
      const { pedido, pagamento } = await pedidoComPagamento('draft');
      await repo.confirmPayment(pagamento.providerRef, PAGO_EM); // order_not_payable
      await ordersRepo.markAwaitingPayment(pedido.id);

      const resultado = await repo.confirmPayment(pagamento.providerRef, PAGO_EM);

      expect(resultado).toBe('already_processed');
      expect(await statusDoPedido(pedido.id)).toBe('awaiting_payment');
    });
  });

  describe('listStuckDeliveries', () => {
    const CORTE = new Date('2026-12-02T12:10:00.000Z');

    async function pagoEm(
      status: OrderStatus,
      paidAt: Date | null,
      pagamento: 'paid' | 'pending' = 'paid',
    ) {
      const pedido = await pedidoFicticio({ status });
      await ordersRepo.create(pedido);
      await repo.create(pagamentoFicticio(pedido.id, { status: pagamento, paidAt }));
      return pedido;
    }

    it('só pedido `paid` com pagamento `paid` confirmado até o corte, mais antigo primeiro', async () => {
      const recente = await pagoEm('paid', new Date('2026-12-02T12:09:00.000Z'));
      const antigo = await pagoEm('paid', new Date('2026-12-02T12:00:00.000Z'));
      const noCorte = await pagoEm('paid', CORTE);
      await pagoEm('paid', new Date('2026-12-02T12:10:00.001Z')); // depois do corte
      await pagoEm('delivered', new Date('2026-12-02T12:00:00.000Z')); // já entregue
      await pagoEm('expired', new Date('2026-12-02T12:00:00.000Z')); // limpo pela LGPD
      await pagoEm('paid', null, 'pending'); // pagamento não confirmado

      const lista = await repo.listStuckDeliveries(CORTE, 10);

      expect(lista).toEqual([
        { orderId: antigo.id, paidAt: new Date('2026-12-02T12:00:00.000Z') },
        { orderId: recente.id, paidAt: new Date('2026-12-02T12:09:00.000Z') },
        { orderId: noCorte.id, paidAt: CORTE },
      ]);
    });

    it('respeita o limite', async () => {
      for (let i = 0; i < 3; i++) await pagoEm('paid', new Date('2026-12-02T12:00:00.000Z'));

      expect(await repo.listStuckDeliveries(CORTE, 2)).toHaveLength(2);
    });

    it('devolve só id e data (nada do pedido)', async () => {
      await pagoEm('paid', new Date('2026-12-02T12:00:00.000Z'));

      const [item] = await repo.listStuckDeliveries(CORTE, 10);

      expect(Object.keys(item ?? {}).sort()).toEqual(['orderId', 'paidAt']);
    });
  });
});
