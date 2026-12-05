import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { buildDeps, type Deps } from '../../src/api/deps';
import { orders, payments } from '../../src/db/schema';
import { newDraftOrder, RETENTION_DAYS, type Order } from '../../src/domain/orders';
import type { Payment } from '../../src/domain/payments/payment';
import { generateToken, hashToken, isValidTokenFormat } from '../../src/domain/token';
import { purgeExpiredOrders } from '../../src/domain/use-cases/purge-expired-orders';
import { sendOrderLink } from '../../src/domain/use-cases/send-order-link';
import { createDb, type Db } from '../../src/infra/d1/db';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { D1PaymentRepository } from '../../src/infra/d1/payment-repository';
import { R2FileStorage } from '../../src/infra/r2-file-storage';
import { FakeCaptcha, reciboFormData } from '../helpers/order-fixtures';
import { FakeMailer, tokenFromMessage } from '../unit/helpers/fake-mailer';
import { FakePaymentProvider } from '../unit/helpers/fake-payment-provider';
import { createTestPlatform } from './helpers/d1';

const SITE = 'https://docgen.example';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Token do link do e-mail com D1 e R2 reais: isolamento entre pedidos, só hash no banco,
 * checkout com o token do e-mail e o 404 depois da limpeza LGPD. Falsos: gateway, captcha
 * e Mailer.
 */
describe('Token do link do e-mail com D1 real', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let repo: D1OrderRepository;
  let provider: FakePaymentProvider;
  let mailer: FakeMailer;
  let api: ReturnType<typeof createApi>;

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    repo = new D1OrderRepository(db);
    api = createApi((env): Deps => ({
      ...buildDeps(env),
      paymentProvider: provider,
      captcha: new FakeCaptcha('ok'),
      email: { enabled: true, mailer, siteUrl: SITE },
    }));
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
    provider = new FakePaymentProvider();
    mailer = new FakeMailer();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  /** Pedido aguardando pagamento, com a cobrança pendente `ref` (paga no gateway falso). */
  async function pedidoAguardando(ref: string, email: string) {
    const tabToken = generateToken();
    const order: Order = {
      ...newDraftOrder({
        id: crypto.randomUUID(),
        tokenHash: await hashToken(tabToken),
        templateId: 'recibo',
        templateVersion: 1,
        formData: reciboFormData(),
        email,
        priceCents: 990,
        now: new Date(),
      }),
      status: 'awaiting_payment',
    };
    await repo.create(order);
    const payment: Payment = {
      id: crypto.randomUUID(),
      orderId: order.id,
      provider: 'mercadopago',
      providerRef: ref,
      method: 'pix',
      amountCents: 990,
      status: 'pending',
      createdAt: new Date(),
      paidAt: null,
      pixCopyPaste: '00020126BRCODEFICTICIO6304ABCD',
      pixQrPngBase64: null,
      pixExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
    };
    await new D1PaymentRepository(db).create(payment);
    provider.charges.set(ref, {
      providerRef: ref,
      status: 'paid',
      amountCents: 990,
      paidAt: new Date(),
    });
    return { order, tabToken };
  }

  /** Pedido gravado direto como `paid` (atalho de Arrange, sem webhook). */
  async function pedidoPago(): Promise<{ order: Order; tabToken: string }> {
    const tabToken = generateToken();
    const order: Order = {
      ...newDraftOrder({
        id: crypto.randomUUID(),
        tokenHash: await hashToken(tabToken),
        templateId: 'recibo',
        templateVersion: 1,
        formData: reciboFormData(),
        email: 'zzq.ficticio@example.com',
        priceCents: 990,
        now: new Date(),
      }),
      status: 'paid',
    };
    await repo.create(order);
    return { order, tabToken };
  }

  function webhook(ref: string) {
    provider.webhookResult = { ok: true, providerRef: ref };
    return api.request(
      `/api/webhooks/pix?data.id=${ref}&type=order`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'order', data: { id: ref } }),
      },
      platform.env,
    );
  }

  const get = (path: string, token: string) =>
    api.request(
      `/api/orders/current${path}`,
      { headers: { authorization: `Bearer ${token}` } },
      platform.env,
    );

  const checkout = (token: string) =>
    api.request(
      '/api/orders/current/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ email: 'zzq.outro@example.com', captchaToken: 'captcha-teste' }),
      },
      platform.env,
    );

  /** Dois pedidos pagos pelo webhook, cada um com o seu e-mail. */
  async function doisPedidosPagos() {
    const a = await pedidoAguardando('ORDFICTICIOA', 'zzq.a@example.com');
    const b = await pedidoAguardando('ORDFICTICIOB', 'zzq.b@example.com');
    expect((await webhook('ORDFICTICIOA')).status).toBe(200);
    expect((await webhook('ORDFICTICIOB')).status).toBe(200);
    const emailTo = (to: string) => {
      const message = mailer.sent.find((m) => m.to === to);
      if (!message) throw new Error(`sem e-mail para ${to}`);
      return tokenFromMessage(message);
    };
    return {
      a: { ...a, emailToken: emailTo('zzq.a@example.com') },
      b: { ...b, emailToken: emailTo('zzq.b@example.com') },
    };
  }

  describe('isolamento entre pedidos', () => {
    it('os quatro tokens (aba e e-mail de dois pedidos) são diferentes e têm 32 bytes', async () => {
      const { a, b } = await doisPedidosPagos();

      const tokens = [a.tabToken, a.emailToken, b.tabToken, b.emailToken];

      expect(new Set(tokens).size).toBe(4);
      for (const token of tokens) {
        expect(isValidTokenFormat(token)).toBe(true);
        expect(Buffer.from(token, 'base64url')).toHaveLength(32);
      }
    });

    it('o token do e-mail de cada pedido acha só o próprio pedido', async () => {
      const { a, b } = await doisPedidosPagos();

      const byA = await repo.findByTokenHash(await hashToken(a.emailToken));
      const byB = await repo.findByTokenHash(await hashToken(b.emailToken));

      expect(byA?.id).toBe(a.order.id);
      expect(byB?.id).toBe(b.order.id);
    });

    it('o download com o token do e-mail de um pedido devolve o PDF desse pedido, não o do outro', async () => {
      const { a, b } = await doisPedidosPagos();
      const pdfA = new Uint8Array(await (await get('/download', a.tabToken)).arrayBuffer());
      const pdfB = new Uint8Array(await (await get('/download', b.tabToken)).arrayBuffer());

      const viaEmailA = new Uint8Array(await (await get('/download', a.emailToken)).arrayBuffer());
      const viaEmailB = new Uint8Array(await (await get('/download', b.emailToken)).arrayBuffer());

      expect(viaEmailA).toEqual(pdfA);
      expect(viaEmailB).toEqual(pdfB);
      // Os dois PDFs vêm de objetos diferentes no R2 (chave por pedido).
      const rows = await platform.db
        .prepare('SELECT id, pdf_key FROM orders')
        .all<{ id: string; pdf_key: string }>();
      expect(new Set(rows.results.map((r) => r.pdf_key)).size).toBe(2);
    });

    it('varredura do banco inteiro: nenhum token em claro em nenhuma coluna de nenhuma tabela', async () => {
      const { a, b } = await doisPedidosPagos();
      const tables = await platform.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
        )
        .all<{ name: string }>();
      expect(tables.results.map((t) => t.name)).toContain('orders');

      let dump = '';
      for (const { name } of tables.results) {
        const rows = await platform.db.prepare(`SELECT * FROM "${name}"`).all();
        dump += JSON.stringify(rows.results);
      }

      for (const token of [a.tabToken, a.emailToken, b.tabToken, b.emailToken]) {
        expect(dump).not.toContain(token);
      }
      expect(dump).toContain(await hashToken(a.emailToken));
      expect(dump).toContain(await hashToken(b.emailToken));
    });

    it.each(['o dono do token criado primeiro', 'o dono do token criado depois'])(
      'colisão forçada (email_token_hash de B = token_hash de A, %s): a busca com o token de A nunca devolve B',
      async (ordem) => {
        // Só acontece se o gerador repetir 256 bits; forçado direto no banco para provar
        // que o OR da busca não entrega o pedido de outra pessoa nem nesse caso.
        const first = await pedidoPago();
        const second = await pedidoPago();
        const [a, b] =
          ordem === 'o dono do token criado primeiro' ? [first, second] : [second, first];
        const hashA = await hashToken(a.tabToken);
        await platform.db
          .prepare('UPDATE orders SET email_token_hash = ? WHERE id = ?')
          .bind(hashA, b.order.id)
          .run();

        const found = await repo.findByTokenHash(hashA);

        expect(found?.id).not.toBe(b.order.id);
      },
    );
  });

  describe('um e-mail só', () => {
    it('pedido delivered que já tem o hash do e-mail: não grava outro nem manda', async () => {
      const { order } = await pedidoPago();
      const first = await sendOrderLink(order.id, {
        orders: repo,
        mailer,
        clock: { now: () => new Date() },
        siteUrl: SITE,
      });
      expect(first.outcome).toBe('sent');
      await repo.markDelivered(order.id, `pdf/${crypto.randomUUID()}.pdf`);
      const hashBefore = (await repo.findById(order.id))?.emailTokenHash;

      const second = await sendOrderLink(order.id, {
        orders: repo,
        mailer,
        clock: { now: () => new Date() },
        siteUrl: SITE,
      });

      expect(second).toEqual({ outcome: 'already_sent' });
      expect(mailer.sent).toHaveLength(1);
      expect((await repo.findById(order.id))?.emailTokenHash).toBe(hashBefore);
    });

    it('webhooks concorrentes do mesmo pagamento: um e-mail só', async () => {
      await pedidoAguardando('ORDFICTICIOC', 'zzq.c@example.com');
      provider.webhookResult = { ok: true, providerRef: 'ORDFICTICIOC' };

      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          api.request(
            '/api/webhooks/pix?data.id=ORDFICTICIOC&type=order',
            {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ type: 'order', data: { id: 'ORDFICTICIOC' } }),
            },
            platform.env,
          ),
        ),
      );

      expect(responses.every((r) => r.status === 200)).toBe(true);
      expect(mailer.attempts).toBe(1);
    });
  });

  describe('checkout com o token do e-mail', () => {
    it.each(['paid', 'delivered'] as const)(
      'pedido %s: 409 already_paid, sem criar cobrança e sem trocar o e-mail',
      async (status) => {
        const {
          a: { order, emailToken },
        } = await doisPedidosPagos();
        if (status === 'paid') {
          await platform.db
            .prepare("UPDATE orders SET status = 'paid', pdf_key = NULL WHERE id = ?")
            .bind(order.id)
            .run();
        }
        const callsBefore = provider.calls.length;

        const res = await checkout(emailToken);

        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ error: 'already_paid' });
        expect(provider.calls).toHaveLength(callsBefore);
        const { results } = await platform.db
          .prepare('SELECT * FROM payments WHERE order_id = ?')
          .bind(order.id)
          .all();
        expect(results).toHaveLength(1);
        expect((await repo.findById(order.id))?.email).toBe('zzq.a@example.com');
      },
    );
  });

  describe('limpeza LGPD', () => {
    it('depois da limpeza, o link do e-mail dá a resposta idêntica (status, corpo e cabeçalhos) à de um token que nunca existiu', async () => {
      const { a } = await doisPedidosPagos();
      await purgeExpiredOrders(
        {
          orders: repo,
          files: new R2FileStorage(platform.files),
          clock: { now: () => new Date(Date.now() + RETENTION_DAYS * DAY_MS + 1000) },
        },
        { batchSize: 10, maxBatches: 1 },
      );

      for (const path of ['', '/preview', '/download']) {
        const apagado = await get(path, a.emailToken);
        const inexistente = await get(path, generateToken());

        expect(apagado.status).toBe(404);
        expect(await apagado.text()).toBe(await inexistente.text());
        expect([...apagado.headers.entries()]).toEqual([...inexistente.headers.entries()]);
      }
    });

    it('a limpeza zera o email_token_hash de todos os pedidos vencidos, não só de um', async () => {
      await doisPedidosPagos();

      await purgeExpiredOrders(
        {
          orders: repo,
          files: new R2FileStorage(platform.files),
          clock: { now: () => new Date(Date.now() + RETENTION_DAYS * DAY_MS + 1000) },
        },
        { batchSize: 10, maxBatches: 1 },
      );

      const { results } = await platform.db
        .prepare('SELECT email_token_hash FROM orders WHERE email_token_hash IS NOT NULL')
        .all();
      expect(results).toHaveLength(0);
    });
  });

  describe('configuração do e-mail inválida', () => {
    it.each([
      ['SITE_URL em http fora de localhost', { SITE_URL: 'http://docgen.example' }],
      ['SITE_URL com caminho', { SITE_URL: 'https://docgen.example/app' }],
      ['SITE_URL lixo', { SITE_URL: 'não é url' }],
      ['sem RESEND_API_KEY', { RESEND_API_KEY: '' }],
    ])('%s: o site continua de pé (/api/health 200)', async (_, override) => {
      const realApi = createApi();
      const env = {
        ...platform.env,
        RESEND_API_KEY: 're_zzqficticio',
        SITE_URL: 'https://docgen.example',
        ...override,
      };

      const res = await realApi.request('/api/health', {}, env);

      expect(res.status).toBe(200);
    });
  });
});
