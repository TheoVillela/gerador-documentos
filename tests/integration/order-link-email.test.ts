import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { buildDeps, type Deps } from '../../src/api/deps';
import { orders, payments } from '../../src/db/schema';
import { newDraftOrder, RETENTION_DAYS, type Order } from '../../src/domain/orders';
import type { Payment } from '../../src/domain/payments/payment';
import { generateToken, hashToken } from '../../src/domain/token';
import { purgeExpiredOrders } from '../../src/domain/use-cases/purge-expired-orders';
import { sendOrderLink } from '../../src/domain/use-cases/send-order-link';
import { createDb, type Db } from '../../src/infra/d1/db';
import { D1OrderRepository } from '../../src/infra/d1/order-repository';
import { D1PaymentRepository } from '../../src/infra/d1/payment-repository';
import { R2FileStorage } from '../../src/infra/r2-file-storage';
import { FakeCaptcha, MARCADORES_PESSOAIS, reciboFormData } from '../helpers/order-fixtures';
import { FakeMailer, tokenFromMessage } from '../unit/helpers/fake-mailer';
import { FakePaymentProvider } from '../unit/helpers/fake-payment-provider';
import { createTestPlatform } from './helpers/d1';

const REF = 'ORD01JFICTICIOEMAIL000001';
const SITE = 'https://docgen.example';
const EMAIL = 'zzq.ficticio@example.com';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * E-mail com o link, com D1 e R2 reais e o composition root de verdade. Falsos: o gateway
 * (webhook autenticado, cobrança paga), o captcha e o Mailer (nada sai para o Resend).
 */
describe('Link do pedido por e-mail com D1 real', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let repo: D1OrderRepository;
  let provider: FakePaymentProvider;
  let mailer: FakeMailer;
  let api: ReturnType<typeof createApi>;

  function deps(env: Env): Deps {
    return {
      ...buildDeps(env),
      paymentProvider: provider,
      captcha: new FakeCaptcha('ok'),
      email: { enabled: true, mailer, siteUrl: SITE },
    };
  }

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    repo = new D1OrderRepository(db);
    api = createApi(deps);
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
    provider = new FakePaymentProvider();
    provider.webhookResult = { ok: true, providerRef: REF };
    provider.charges.set(REF, {
      providerRef: REF,
      status: 'paid',
      amountCents: 990,
      paidAt: new Date(),
    });
    mailer = new FakeMailer();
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
        email: EMAIL,
        priceCents: 990,
        now: new Date(),
      }),
      status,
    };
    await repo.create(order);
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

  const get = (path: string, token: string) =>
    api.request(
      `/api/orders/current${path}`,
      { headers: { authorization: `Bearer ${token}` } },
      platform.env,
    );

  async function row(id: string) {
    const [found] = await db.select().from(orders).where(eq(orders.id, id));
    return found;
  }

  it('webhook → um e-mail; token diferente do da aba; no banco só o hash', async () => {
    const { token, order } = await pedido();

    expect((await webhook()).status).toBe(200);

    const emailToken = tokenFromMessage(mailer.only());
    expect(emailToken).not.toBe(token);
    const saved = await row(order.id);
    expect(saved?.emailTokenHash).toBe(await hashToken(emailToken));
    expect(saved?.tokenHash).toBe(await hashToken(token));
    // Nenhuma coluna guarda o token puro.
    const raw = await platform.db.prepare('SELECT * FROM orders WHERE id = ?').bind(order.id).all();
    expect(JSON.stringify(raw.results)).not.toContain(emailToken);
    expect(JSON.stringify(raw.results)).not.toContain(token);
  });

  it('o token do e-mail abre o resumo, a prévia e o download; token errado dá o mesmo 404', async () => {
    const { order } = await pedido();
    await webhook();
    const emailToken = tokenFromMessage(mailer.only());

    expect((await get('', emailToken)).status).toBe(200);
    expect((await get('/preview', emailToken)).status).toBe(200);
    const download = await get('/download', emailToken);
    expect(download.status).toBe(200);
    expect((await row(order.id))?.status).toBe('delivered');

    for (const path of ['', '/preview', '/download']) {
      const wrong = await get(path, generateToken());
      const malformed = await get(path, 'x');
      expect(wrong.status).toBe(404);
      expect(malformed.status).toBe(404);
      expect(await wrong.text()).toBe(await malformed.text());
    }
  });

  it('webhook repetido: um e-mail só', async () => {
    await pedido();

    expect((await webhook()).status).toBe(200);
    expect((await webhook()).status).toBe(200);

    expect(mailer.attempts).toBe(1);
  });

  it('chamadas concorrentes de sendOrderLink: o compare-and-set do D1 deixa um e-mail só', async () => {
    const { order } = await pedido('paid');
    const useCaseDeps = { orders: repo, mailer, clock: { now: () => new Date() }, siteUrl: SITE };

    const results = await Promise.all(
      Array.from({ length: 5 }, () => sendOrderLink(order.id, useCaseDeps)),
    );

    expect(results.filter((r) => r.outcome === 'sent')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'already_sent')).toHaveLength(4);
    expect(mailer.sent).toHaveLength(1);
    expect((await row(order.id))?.emailTokenHash).toBe(
      await hashToken(tokenFromMessage(mailer.only())),
    );
  });

  it('setEmailTokenHash: só grava se nulo e com o pedido pago', async () => {
    const unpaid = await pedidoSemPagamento('awaiting_payment');
    const paid = await pedidoSemPagamento('paid');
    const expired = await pedidoSemPagamento('expired');
    const h1 = await hashToken(generateToken());
    const h2 = await hashToken(generateToken());

    expect(await repo.setEmailTokenHash(unpaid.id, h1)).toBe(false);
    expect(await repo.setEmailTokenHash(expired.id, h1)).toBe(false);
    expect(await repo.setEmailTokenHash(paid.id, h1)).toBe(true);
    expect(await repo.setEmailTokenHash(paid.id, h2)).toBe(false);
    expect((await row(paid.id))?.emailTokenHash).toBe(h1);
  });

  it('o índice UNIQUE recusa o mesmo hash em dois pedidos', async () => {
    const a = await pedidoSemPagamento('paid');
    const b = await pedidoSemPagamento('paid');
    const hash = await hashToken(generateToken());
    await repo.setEmailTokenHash(a.id, hash);

    await expect(repo.setEmailTokenHash(b.id, hash)).rejects.toThrow();
  });

  it('falha do Mailer não muda a resposta do webhook nem o download', async () => {
    const { token, order } = await pedido();
    mailer.failWith = new Error('Resend fora');

    const res = await webhook();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await row(order.id))?.status).toBe('delivered');
    expect((await get('/download', token)).status).toBe(200);
  });

  it('o corpo do e-mail não tem nada do formulário', async () => {
    await pedido();
    await webhook();
    const { subject, text, html } = mailer.only();

    for (const marcador of MARCADORES_PESSOAIS) {
      expect(`${subject}${text}${html}`).not.toContain(marcador);
    }
  });

  it('limpeza LGPD: zera email_token_hash e o link do e-mail passa a dar 404', async () => {
    const { order } = await pedido();
    await webhook();
    const emailToken = tokenFromMessage(mailer.only());
    expect((await get('/download', emailToken)).status).toBe(200);

    const result = await purgeExpiredOrders(
      {
        orders: repo,
        files: new R2FileStorage(platform.files),
        clock: { now: () => new Date(Date.now() + RETENTION_DAYS * DAY_MS + 1000) },
      },
      { batchSize: 10, maxBatches: 1 },
    );

    expect(result.erased).toBe(1);
    const saved = await row(order.id);
    expect(saved?.emailTokenHash).toBeNull();
    expect(saved?.status).toBe('expired');
    expect(await repo.findByTokenHash(await hashToken(emailToken))).toBeNull();
    for (const path of ['', '/preview', '/download']) {
      expect((await get(path, emailToken)).status).toBe(404);
    }
  });

  /** Pedido gravado direto num status, sem pagamento (atalho de Arrange). */
  async function pedidoSemPagamento(status: Order['status']) {
    const order: Order = {
      ...newDraftOrder({
        id: crypto.randomUUID(),
        tokenHash: await hashToken(generateToken()),
        templateId: 'recibo',
        templateVersion: 1,
        formData: status === 'expired' ? {} : reciboFormData(),
        email: status === 'expired' ? null : EMAIL,
        priceCents: 990,
        now: new Date(),
      }),
      status,
    };
    await repo.create(order);
    return order;
  }
});
