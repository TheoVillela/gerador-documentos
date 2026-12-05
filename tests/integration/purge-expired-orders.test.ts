import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { orders, payments } from '../../src/db/schema';
import {
  isExpired,
  ORDER_STATUSES,
  RETENTION_DAYS,
  UNPAID_RETENTION_HOURS,
  type Order,
  type OrderStatus,
} from '../../src/domain/orders';
import type { Clock, ExpiredOrderRef, FileStorage } from '../../src/domain/ports';
import {
  purgeExpiredOrders,
  type PurgeExpiredOrdersOptions,
} from '../../src/domain/use-cases/purge-expired-orders';
import { createDb, type Db } from '../../src/infra/d1/db';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { D1PaymentRepository } from '../../src/infra/d1/payment-repository';
import { R2FileStorage } from '../../src/infra/r2-file-storage';
import { createTestPlatform } from './helpers/d1';
import { AGORA, pagamentoFicticio, pedidoFicticio } from './helpers/fixtures';

/**
 * Limpeza de 30 dias / 48 h (LGPD) de ponta a ponta: caso de uso + D1 real + R2 real
 * (workerd local, em memória). Relógio falso só no `Date` (`toFake: ['Date']`): os
 * timers reais continuam, porque o proxy do workerd depende deles.
 */

const SEG_MS = 1000;
const MIN_MS = 60 * SEG_MS;
const HORA_MS = 60 * MIN_MS;
const DIA_MS = 24 * HORA_MS;
const CRIADO_EM = AGORA;
const OPCOES: PurgeExpiredOrdersOptions = { batchSize: 50, maxBatches: 5 };
const PDF = Uint8Array.of(0x25, 0x50, 0x44, 0x46); // "%PDF"

/** Dados pessoais do `pedidoFicticio` que não podem sobrar no banco depois da limpeza. */
const DADOS_PESSOAIS = [
  'Joana Exemplo',
  '529.982.247-25',
  'Rua Inventada',
  'joana.exemplo@example.com',
];

const relogioDoSistema: Clock = { now: () => new Date() };
const depoisDe = (ms: number) => new Date(CRIADO_EM.getTime() + ms);
/** Id com ordem conhecida (a paginação do cron é por id). */
const idOrdenado = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Storage que delega ao R2 real e falha nas chaves escolhidas (simula R2 fora do ar). */
class R2Instavel implements FileStorage {
  readonly falharEm = new Set<string>();
  readonly deletes: string[] = [];
  constructor(private readonly r2: FileStorage) {}

  put(key: string, data: Uint8Array, contentType: string) {
    return this.r2.put(key, data, contentType);
  }
  get(key: string) {
    return this.r2.get(key);
  }
  async delete(key: string) {
    this.deletes.push(key);
    if (this.falharEm.has(key)) {
      const err = new Error('R2 indisponível');
      err.name = 'R2Error';
      throw err;
    }
    await this.r2.delete(key);
  }
}

/**
 * Repositório D1 real que roda uma ação concorrente logo depois do `listExpired`:
 * reproduz a janela entre a leitura do cron e o `erasePersonalData`.
 */
class D1ComCorrida extends D1OrderRepository {
  depoisDoList: (() => Promise<void>) | null = null;

  override async listExpired(now: Date, limit: number, afterId?: string) {
    const lista = await super.listExpired(now, limit, afterId);
    const acao = this.depoisDoList;
    this.depoisDoList = null;
    if (acao) await acao();
    return lista;
  }
}

describe('purgeExpiredOrders com D1 e R2 reais', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let repo: D1ComCorrida;
  let pagamentos: D1PaymentRepository;
  let r2: R2FileStorage;
  let storage: R2Instavel;

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    repo = new D1ComCorrida(db);
    pagamentos = new D1PaymentRepository(db);
    r2 = new R2FileStorage(platform.files);
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
    repo.depoisDoList = null;
    storage = new R2Instavel(r2);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CRIADO_EM);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const deps = () => ({ orders: repo, files: storage, clock: relogioDoSistema });
  const limpar = (opcoes: PurgeExpiredOrdersOptions = OPCOES) => purgeExpiredOrders(deps(), opcoes);

  /** Grava um pedido criado em `CRIADO_EM` (e o PDF no R2, se tiver `pdfKey`). */
  async function criar(status: OrderStatus, overrides: Partial<Order> = {}) {
    const pedido = await pedidoFicticio({ status, ...overrides }, CRIADO_EM);
    await repo.create(pedido);
    if (pedido.pdfKey) await r2.put(pedido.pdfKey, PDF, 'application/pdf');
    return pedido;
  }

  const linhaCrua = (id: string) =>
    platform.db
      .prepare('SELECT * FROM orders WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();

  const foiApagado = async (id: string) =>
    expect(await repo.findById(id)).toMatchObject({
      status: 'expired',
      formData: null,
      email: null,
      pdfKey: null,
    });

  describe('limites exatos de tempo (relógio falso)', () => {
    it.each(['draft', 'awaiting_payment'] as const)(
      '%s: com 47:59:59 continua intacto',
      async (status) => {
        const pedido = await criar(status);
        vi.setSystemTime(depoisDe(47 * HORA_MS + 59 * MIN_MS + 59 * SEG_MS));

        const resultado = await limpar();

        expect(resultado.erased).toBe(0);
        expect(await repo.findById(pedido.id)).toEqual(pedido);
      },
    );

    it.each(['draft', 'awaiting_payment'] as const)(
      '%s: com 48:00:00 exatas os dados são apagados',
      async (status) => {
        const pedido = await criar(status);
        vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));

        const resultado = await limpar();

        expect(resultado.erased).toBe(1);
        await foiApagado(pedido.id);
      },
    );

    it.each(['paid', 'delivered'] as const)(
      '%s: com 29d23h59m o pedido e o PDF continuam',
      async (status) => {
        const pedido = await criar(status, { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
        vi.setSystemTime(depoisDe(29 * DIA_MS + 23 * HORA_MS + 59 * MIN_MS));

        const resultado = await limpar();

        expect(resultado.erased).toBe(0);
        expect(await repo.findById(pedido.id)).toEqual(pedido);
        expect(await r2.get(pedido.pdfKey ?? '')).not.toBeNull();
      },
    );

    it.each(['paid', 'delivered'] as const)(
      '%s: com 30 dias exatos os dados e o PDF no R2 são apagados',
      async (status) => {
        const pedido = await criar(status, { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
        vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));

        const resultado = await limpar();

        expect(resultado.erased).toBe(1);
        await foiApagado(pedido.id);
        expect(await r2.get(pedido.pdfKey ?? '')).toBeNull();
      },
    );

    it.each(['paid', 'delivered'] as const)(
      '%s criado há 3 dias não é tocado pela regra das 48 h',
      async (status) => {
        const pedido = await criar(status, { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
        vi.setSystemTime(depoisDe(3 * DIA_MS));

        const resultado = await limpar();

        expect(resultado).toMatchObject({ erased: 0, skipped: 0, failed: 0, batches: 0 });
        expect(await repo.findById(pedido.id)).toEqual(pedido);
        expect(storage.deletes).toEqual([]);
      },
    );

    it('propriedade: o SQL do listExpired concorda com isExpired em todos os status e idades', async () => {
      // Pedidos de várias idades em volta dos dois prazos, em todos os status, inclusive
      // `expired` que ainda tem dado (defesa em profundidade: o SQL também o pega).
      const idades = [
        0,
        HORA_MS,
        48 * HORA_MS - 1,
        48 * HORA_MS,
        48 * HORA_MS + 1,
        3 * DIA_MS,
        30 * DIA_MS - 1,
        30 * DIA_MS,
        31 * DIA_MS,
      ];
      const status = ORDER_STATUSES;
      const agora = depoisDe(31 * DIA_MS);
      const criados: Order[] = [];
      for (const s of status) {
        for (const idade of idades) {
          const pedido = await pedidoFicticio({ status: s }, new Date(agora.getTime() - idade));
          await repo.create(pedido);
          criados.push(pedido);
        }
      }

      const listados = await repo.listExpired(agora, 1000);

      const esperados = criados.filter((p) => isExpired(p, agora)).map((p) => p.id);
      expect(listados.map((p) => p.id).sort()).toEqual(esperados.sort());
    });
  });

  describe('o que fica no banco depois da limpeza', () => {
    it('ficam status expired, template, versão, valor e datas; form_data, email, pdf_key e email_token_hash ficam nulos', async () => {
      const pedido = await criar('delivered', {
        pdfKey: `pdf/${crypto.randomUUID()}.pdf`,
        emailTokenHash: 'e'.repeat(64),
      });
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));

      await limpar();

      expect(await linhaCrua(pedido.id)).toEqual({
        id: pedido.id,
        token_hash: pedido.tokenHash,
        template_id: pedido.templateId,
        template_version: pedido.templateVersion,
        price_cents: pedido.priceCents,
        status: 'expired',
        form_data: null,
        email: null,
        pdf_key: null,
        email_token_hash: null,
        created_at: pedido.createdAt.getTime(),
        expires_at: pedido.expiresAt.getTime(),
      });
    });

    it('nenhum dado pessoal sobra na linha (nome, CPF, endereço, e-mail)', async () => {
      const pedido = await criar('awaiting_payment');
      vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));

      await limpar();

      const linha = JSON.stringify(await linhaCrua(pedido.id));
      for (const dado of DADOS_PESSOAIS) expect(linha).not.toContain(dado);
    });

    it('o token_hash fica: é SHA-256 de um token aleatório, não identifica ninguém sozinho', async () => {
      // Decisão: manter o hash deixa o link antigo responder "expirado" (e não 404 de
      // link errado) e garante que um token novo nunca colida com um pedido apagado.
      const pedido = await criar('draft');
      vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));

      await limpar();

      const lido = await repo.findByTokenHash(pedido.tokenHash);
      expect(lido?.id).toBe(pedido.id);
      expect(lido?.status).toBe('expired');
      expect(pedido.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('o pagamento ligado ao pedido continua (não tem dado pessoal, é registro financeiro)', async () => {
      const pedido = await criar('awaiting_payment');
      const pagamento = pagamentoFicticio(pedido.id);
      await pagamentos.create(pagamento);
      vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));

      await limpar();

      expect(await pagamentos.findByProviderRef(pagamento.providerRef)).toEqual(pagamento);
    });

    it('pedido expired já limpo não é listado nem processado de novo na execução seguinte', async () => {
      const pedido = await criar('delivered', { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));
      await limpar();
      const apagaSpy = vi.spyOn(repo, 'erasePersonalData');
      vi.setSystemTime(depoisDe((RETENTION_DAYS + 1) * DIA_MS));

      const segunda = await limpar();

      expect(segunda).toMatchObject({ erased: 0, skipped: 0, failed: 0, batches: 0 });
      expect(apagaSpy).not.toHaveBeenCalled();
      expect(storage.deletes).toEqual([pedido.pdfKey]);
    });

    it('Pix que chega depois da limpeza não ressuscita o pedido (order_not_payable)', async () => {
      const pedido = await criar('awaiting_payment');
      const pagamento = pagamentoFicticio(pedido.id);
      await pagamentos.create(pagamento);
      vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));
      await limpar();

      const resultado = await pagamentos.confirmPayment(pagamento.providerRef, new Date());

      expect(resultado).toBe('order_not_payable');
      await foiApagado(pedido.id);
    });
  });

  describe('corridas entre o listExpired e o erasePersonalData', () => {
    it('Pix confirmado pelo webhook no meio: o pedido vira paid e nada é apagado', async () => {
      const pedido = await criar('awaiting_payment');
      const pagamento = pagamentoFicticio(pedido.id);
      await pagamentos.create(pagamento);
      vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));
      repo.depoisDoList = async () => {
        expect(await pagamentos.confirmPayment(pagamento.providerRef, new Date())).toBe(
          'confirmed',
        );
      };

      const resultado = await limpar();

      expect(resultado).toMatchObject({ erased: 0, skipped: 1, failed: 0 });
      expect(await repo.findById(pedido.id)).toEqual({ ...pedido, status: 'paid' });
    });

    it('Pix confirmado no meio: na execução seguinte o pedido pago (3 dias) não é apagado', async () => {
      const pedido = await criar('awaiting_payment');
      const pagamento = pagamentoFicticio(pedido.id);
      await pagamentos.create(pagamento);
      vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));
      repo.depoisDoList = async () => {
        await pagamentos.confirmPayment(pagamento.providerRef, new Date());
      };
      await limpar();
      vi.setSystemTime(depoisDe(3 * DIA_MS));

      const resultado = await limpar();

      expect(resultado.erased).toBe(0);
      expect(await repo.findById(pedido.id)).toEqual({ ...pedido, status: 'paid' });
    });

    it('entrega grava o PDF no meio: nada é apagado e o PDF novo não fica órfão no R2', async () => {
      const pedido = await criar('paid');
      const chave = `pdf/${crypto.randomUUID()}.pdf`;
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));
      repo.depoisDoList = async () => {
        await r2.put(chave, PDF, 'application/pdf');
        expect(await repo.markDelivered(pedido.id, chave)).toBe(true);
      };

      const resultado = await limpar();

      expect(resultado).toMatchObject({ erased: 0, skipped: 1, failed: 0 });
      expect(await repo.findById(pedido.id)).toEqual({
        ...pedido,
        status: 'delivered',
        pdfKey: chave,
      });
      expect(await r2.get(chave)).not.toBeNull();
    });

    it('entrega gravou o PDF no meio: a execução seguinte apaga o PDF novo e os dados', async () => {
      const pedido = await criar('paid');
      const chave = `pdf/${crypto.randomUUID()}.pdf`;
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));
      repo.depoisDoList = async () => {
        await r2.put(chave, PDF, 'application/pdf');
        await repo.markDelivered(pedido.id, chave);
      };
      await limpar();

      const resultado = await limpar();

      expect(resultado.erased).toBe(1);
      await foiApagado(pedido.id);
      expect(await r2.get(chave)).toBeNull();
    });
  });

  describe('R2', () => {
    it('falha no delete mantém pdf_key e dados no D1, o PDF no R2 e não chama erasePersonalData', async () => {
      const pedido = await criar('delivered', { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
      storage.falharEm.add(pedido.pdfKey ?? '');
      const apagaSpy = vi.spyOn(repo, 'erasePersonalData');
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));

      const resultado = await limpar();

      expect(resultado).toMatchObject({ erased: 0, failed: 1 });
      expect(resultado.failures).toEqual([
        expect.objectContaining({ orderId: pedido.id, stage: 'storage' }),
      ]);
      expect(apagaSpy).not.toHaveBeenCalled();
      expect(await repo.findById(pedido.id)).toEqual(pedido);
      expect(await r2.get(pedido.pdfKey ?? '')).not.toBeNull();
    });

    it('depois de uma falha no R2, a execução seguinte tenta de novo e apaga', async () => {
      const pedido = await criar('delivered', { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
      storage.falharEm.add(pedido.pdfKey ?? '');
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));
      await limpar();
      storage.falharEm.clear();
      vi.setSystemTime(depoisDe((RETENTION_DAYS + 1) * DIA_MS));

      const resultado = await limpar();

      expect(resultado).toMatchObject({ erased: 1, failed: 0 });
      await foiApagado(pedido.id);
      expect(await r2.get(pedido.pdfKey ?? '')).toBeNull();
    });

    it('PDF que já não existe no R2 (delete idempotente) não impede apagar os dados', async () => {
      // Ex.: execução anterior apagou no R2 e caiu antes de gravar no D1.
      const pedido = await criar('delivered', { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
      await r2.delete(pedido.pdfKey ?? '');
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));

      const resultado = await limpar();

      expect(resultado).toMatchObject({ erased: 1, failed: 0 });
      await foiApagado(pedido.id);
    });

    it('apaga só o PDF do pedido vencido; o PDF de um pedido dentro do prazo fica', async () => {
      const vencido = await criar('delivered', { pdfKey: `pdf/${crypto.randomUUID()}.pdf` });
      vi.setSystemTime(depoisDe(10 * DIA_MS));
      const recente = await pedidoFicticio(
        { status: 'delivered', pdfKey: `pdf/${crypto.randomUUID()}.pdf` },
        new Date(),
      );
      await repo.create(recente);
      await r2.put(recente.pdfKey ?? '', PDF, 'application/pdf');
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));

      await limpar();

      expect(await r2.get(vencido.pdfKey ?? '')).toBeNull();
      expect(await r2.get(recente.pdfKey ?? '')).not.toBeNull();
      expect(await repo.findById(recente.id)).toEqual(recente);
    });
  });

  describe('lotes', () => {
    async function criarVencidos(qtd: number, status: OrderStatus = 'draft', primeiroId = 1) {
      const criados: Order[] = [];
      for (let i = 0; i < qtd; i++) {
        criados.push(await criar(status, { id: idOrdenado(primeiroId + i) }));
      }
      return criados;
    }

    it('mais pedidos que batchSize*maxBatches: para no teto e a execução seguinte continua', async () => {
      const todos = await criarVencidos(7);
      vi.setSystemTime(depoisDe(UNPAID_RETENTION_HOURS * HORA_MS));

      const primeira = await limpar({ batchSize: 2, maxBatches: 2 });
      const restantesDepoisDaPrimeira = await repo.listExpired(new Date(), 100);
      const segunda = await limpar({ batchSize: 2, maxBatches: 2 });

      expect(primeira).toMatchObject({ erased: 4, batches: 2 });
      expect(restantesDepoisDaPrimeira.map((p) => p.id)).toEqual(todos.slice(4).map((p) => p.id));
      expect(segunda).toMatchObject({ erased: 3, batches: 2 });
      for (const p of todos) await foiApagado(p.id);
    });

    it('um lote inteiro falhando no R2 não trava a fila: os pedidos seguintes são apagados', async () => {
      const comFalha: Order[] = [];
      for (let i = 1; i <= 2; i++) {
        const chave = `pdf/${crypto.randomUUID()}.pdf`;
        comFalha.push(await criar('delivered', { id: idOrdenado(i), pdfKey: chave }));
        storage.falharEm.add(chave);
      }
      const saudaveis = await criarVencidos(3, 'delivered', 3);
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));

      const resultado = await limpar({ batchSize: 2, maxBatches: 10 });

      expect(resultado).toMatchObject({ erased: 3, failed: 2, batches: 3 });
      for (const p of saudaveis) await foiApagado(p.id);
      for (const p of comFalha) expect(await repo.findById(p.id)).toEqual(p);
    });

    it('nenhum pedido é processado duas vezes na mesma execução (com falhas e compare-and-set falso)', async () => {
      const comFalha = await criar('delivered', {
        id: idOrdenado(1),
        pdfKey: `pdf/${crypto.randomUUID()}.pdf`,
      });
      storage.falharEm.add(comFalha.pdfKey ?? '');
      const pulado = await criar('awaiting_payment', { id: idOrdenado(2) });
      await criarVencidos(5, 'draft', 3);
      const apagados: string[] = [];
      const apagar = repo.erasePersonalData.bind(repo);
      vi.spyOn(repo, 'erasePersonalData').mockImplementation(async (ref: ExpiredOrderRef) => {
        apagados.push(ref.id);
        // Pedido pulado: finge que mudou no meio (fica com os dados e continua listável).
        return ref.id === pulado.id ? false : apagar(ref);
      });
      vi.setSystemTime(depoisDe(RETENTION_DAYS * DIA_MS));

      const resultado = await limpar({ batchSize: 2, maxBatches: 10 });

      expect(resultado).toMatchObject({ erased: 5, skipped: 1, failed: 1 });
      expect(new Set(apagados).size).toBe(apagados.length);
      expect(new Set(storage.deletes).size).toBe(storage.deletes.length);
      expect(apagados).toHaveLength(6);
    });
  });
});
