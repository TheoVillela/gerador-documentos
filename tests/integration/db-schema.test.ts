import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema';
import { orders, payments, type NewOrderRow, type NewPaymentRow } from '../../src/db/schema';
import { createTestD1 } from './helpers/d1';

// Dados fictícios. Nunca use dados reais em testes.
const AGORA = new Date('2026-12-02T12:00:00.000Z');
const EM_30_DIAS = new Date('2027-01-01T12:00:00.000Z');

function novoPedido(overrides: Partial<NewOrderRow> = {}): NewOrderRow {
  return {
    id: crypto.randomUUID(),
    tokenHash: crypto.randomUUID(), // só precisa ser único aqui; o hash real vem na T02
    templateId: 'recibo',
    templateVersion: 1,
    formData: { pagador: 'Fulano de Tal', valorCentavos: 15000 },
    email: 'fulano@example.com',
    priceCents: 1490,
    createdAt: AGORA,
    expiresAt: EM_30_DIAS,
    ...overrides,
  };
}

function novoPagamento(orderId: string, overrides: Partial<NewPaymentRow> = {}): NewPaymentRow {
  return {
    id: crypto.randomUUID(),
    orderId,
    provider: 'mercadopago',
    providerRef: `pix-${crypto.randomUUID()}`,
    amountCents: 1490,
    createdAt: AGORA,
    ...overrides,
  };
}

/** Confere a mensagem do SQLite, que o Drizzle embrulha em `cause`. */
async function esperaErroDoBanco(acao: Promise<unknown>, mensagem: RegExp) {
  const erro = await acao.then(
    () => null,
    (e: unknown) => e,
  );
  expect(erro, 'a operação deveria ter sido recusada pelo banco').toBeInstanceOf(Error);
  const err = erro as Error & { cause?: Error };
  expect(`${err.message} ${err.cause?.message ?? ''}`).toMatch(mensagem);
}

describe('schema do banco (D1 real, em memória)', () => {
  let d1: Awaited<ReturnType<typeof createTestD1>>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    d1 = await createTestD1();
    db = drizzle(d1.db, { schema });
  });

  afterAll(async () => {
    await d1?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
  });

  describe('migrations', () => {
    it('criam as tabelas orders e payments', async () => {
      const tabelas = await d1.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all<{ name: string }>();
      const nomes = tabelas.results.map((t) => t.name);
      expect(nomes).toContain('orders');
      expect(nomes).toContain('payments');
    });

    it('criam os índices usados pelo cron de limpeza e pela busca de pagamentos', async () => {
      const indices = await d1.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all<{ name: string }>();
      const nomes = indices.results.map((i) => i.name);
      expect(nomes).toContain('orders_expires_at_idx');
      expect(nomes).toContain('payments_order_id_idx');
    });

    it('0001 acrescenta em payments as colunas do Pix, anuláveis', async () => {
      const colunas = await d1.db
        .prepare('SELECT name, "notnull" AS required, type FROM pragma_table_info(\'payments\')')
        .all<{ name: string; required: number; type: string }>();
      const porNome = Object.fromEntries(colunas.results.map((c) => [c.name, c]));
      expect(porNome.pix_copy_paste).toMatchObject({ type: 'TEXT', required: 0 });
      expect(porNome.pix_qr_png_base64).toMatchObject({ type: 'TEXT', required: 0 });
      expect(porNome.pix_expires_at).toMatchObject({ type: 'INTEGER', required: 0 });
    });
  });

  describe('orders', () => {
    it('grava e lê um pedido com form_data em JSON e datas', async () => {
      const pedido = novoPedido();
      await db.insert(orders).values(pedido);

      const [lido] = await db.select().from(orders).where(eq(orders.id, pedido.id!));

      expect(lido).toBeDefined();
      expect(lido!.status).toBe('draft'); // valor padrão
      expect(lido!.formData).toEqual(pedido.formData);
      expect(lido!.createdAt).toEqual(AGORA);
      expect(lido!.expiresAt).toEqual(EM_30_DIAS);
      expect(lido!.pdfKey).toBeNull();
    });

    it('aceita form_data e email nulos (estado depois da limpeza LGPD)', async () => {
      const pedido = novoPedido({ formData: null, email: null });
      await db.insert(orders).values(pedido);

      const [lido] = await db.select().from(orders).where(eq(orders.id, pedido.id!));
      expect(lido!.formData).toBeNull();
      expect(lido!.email).toBeNull();
    });

    it('recusa dois pedidos com o mesmo token_hash', async () => {
      await db.insert(orders).values(novoPedido({ tokenHash: 'hash-repetido' }));

      await esperaErroDoBanco(
        db.insert(orders).values(novoPedido({ tokenHash: 'hash-repetido' })),
        /UNIQUE constraint failed: orders\.token_hash/,
      );
    });

    it('recusa status fora da lista', async () => {
      await esperaErroDoBanco(
        db.run(
          sql`INSERT INTO orders (id, token_hash, template_id, template_version, price_cents, status, created_at, expires_at)
              VALUES ('x', 'h', 'recibo', 1, 1490, 'pago_pelo_navegador', 0, 0)`,
        ),
        /CHECK constraint failed: orders_status_check/,
      );
    });

    it('recusa preço negativo', async () => {
      await esperaErroDoBanco(
        db.insert(orders).values(novoPedido({ priceCents: -1 })),
        /CHECK constraint failed: orders_price_check/,
      );
    });

    it('recusa template_version menor que 1', async () => {
      await esperaErroDoBanco(
        db.insert(orders).values(novoPedido({ templateVersion: 0 })),
        /CHECK constraint failed: orders_template_version_check/,
      );
    });
  });

  describe('payments', () => {
    it('grava um pagamento ligado a um pedido, com padrões pix e pending', async () => {
      const pedido = novoPedido();
      await db.insert(orders).values(pedido);
      const pagamento = novoPagamento(pedido.id!);
      await db.insert(payments).values(pagamento);

      const [lido] = await db.select().from(payments).where(eq(payments.id, pagamento.id!));
      expect(lido!.method).toBe('pix');
      expect(lido!.status).toBe('pending');
      expect(lido!.paidAt).toBeNull();
    });

    it('recusa o mesmo provider_ref duas vezes (base da idempotência do webhook)', async () => {
      const pedido = novoPedido();
      await db.insert(orders).values(pedido);
      await db.insert(payments).values(novoPagamento(pedido.id!, { providerRef: 'pix-123' }));

      await esperaErroDoBanco(
        db.insert(payments).values(novoPagamento(pedido.id!, { providerRef: 'pix-123' })),
        /UNIQUE constraint failed: payments\.provider_ref/,
      );
    });

    it('recusa pagamento de um pedido que não existe', async () => {
      await esperaErroDoBanco(
        db.insert(payments).values(novoPagamento('pedido-inexistente')),
        /FOREIGN KEY constraint failed/,
      );
    });

    it('impede apagar um pedido que tem pagamento', async () => {
      const pedido = novoPedido();
      await db.insert(orders).values(pedido);
      await db.insert(payments).values(novoPagamento(pedido.id!));

      await esperaErroDoBanco(
        db.delete(orders).where(eq(orders.id, pedido.id!)),
        /FOREIGN KEY constraint failed/,
      );
    });

    it('recusa valor zero ou negativo', async () => {
      const pedido = novoPedido();
      await db.insert(orders).values(pedido);

      await esperaErroDoBanco(
        db.insert(payments).values(novoPagamento(pedido.id!, { amountCents: 0 })),
        /CHECK constraint failed: payments_amount_check/,
      );
    });

    it('recusa gateway desconhecido', async () => {
      const pedido = novoPedido();
      await db.insert(orders).values(pedido);

      await esperaErroDoBanco(
        db.run(
          sql`INSERT INTO payments (id, order_id, provider, provider_ref, amount_cents, created_at)
              VALUES ('p', ${pedido.id}, 'gateway_falso', 'ref', 1490, 0)`,
        ),
        /CHECK constraint failed: payments_provider_check/,
      );
    });
  });
});
