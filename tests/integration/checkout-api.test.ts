import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { buildDeps } from '../../src/api/deps';
import { orders, payments } from '../../src/db/schema';
import { UNPAID_RETENTION_HOURS } from '../../src/domain/orders';
import { PIX_EXPIRATION_MINUTES } from '../../src/domain/payments/payment';
import {
  PaymentProviderError,
  type CreatePixChargeInput,
  type PixCharge,
} from '../../src/domain/payments/provider';
import { hashToken } from '../../src/domain/token';
import { createDb, type Db } from '../../src/infra/d1/db';
import { FakeCaptcha, reciboFormData } from '../helpers/order-fixtures';
import { FakeClock } from '../unit/helpers/fake-clock';
import { FakePaymentProvider } from '../unit/helpers/fake-payment-provider';
import { createTestPlatform } from './helpers/d1';
import { DOCUMENT_PRICE_CENTS } from '../../src/domain/pricing';

const AGORA = '2026-12-04T15:00:00.000Z';
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const EMAIL = 'zzq.ficticio@example.com';

/**
 * Gateway falso que segura cada criação até `esperar` chamadas chegarem (barreira).
 * Força o pior caso da corrida: todas as requisições leem "nenhum pagamento" no D1
 * antes de qualquer uma gravar.
 */
class BarrierPaymentProvider extends FakePaymentProvider {
  esperar = 1;
  private chegaram = 0;
  private liberar: (() => void) | null = null;
  private readonly barreira = new Promise<void>((resolve) => (this.liberar = resolve));

  override async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    this.chegaram++;
    if (this.chegaram >= this.esperar) this.liberar?.();
    await this.barreira;
    return super.createPixCharge(input);
  }
}

/**
 * Checkout pela API com o composition root de verdade (D1OrderRepository e
 * D1PaymentRepository no D1 do workerd local). Falsos: captcha, gateway e relógio.
 */
describe('Checkout com D1 real', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let db: Db;
  let clock: FakeClock;
  let provider: BarrierPaymentProvider;
  let api: ReturnType<typeof createApi>;

  beforeAll(async () => {
    platform = await createTestPlatform();
    db = createDb(platform.db);
    api = createApi((env) => ({
      ...buildDeps(env),
      captcha: new FakeCaptcha('ok'),
      paymentProvider: provider,
      clock,
    }));
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(async () => {
    await db.delete(payments);
    await db.delete(orders);
    clock = new FakeClock(AGORA);
    provider = new BarrierPaymentProvider();
    provider.now = () => clock.now();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  async function criarPedido(): Promise<string> {
    const res = await api.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          templateId: 'recibo',
          formData: reciboFormData(),
          captchaToken: 'captcha-de-teste',
        }),
      },
      platform.env,
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { token: string }).token;
  }

  const checkout = (token: string, email = EMAIL) =>
    api.request(
      '/api/orders/current/checkout',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ email, captchaToken: 'captcha-de-teste' }),
      },
      platform.env,
    );

  async function linhaDoPedido(token: string) {
    return platform.db
      .prepare('SELECT * FROM orders WHERE token_hash = ?')
      .bind(await hashToken(token))
      .first<Record<string, unknown>>();
  }

  async function pagamentosDoPedido(token: string) {
    const pedido = await linhaDoPedido(token);
    const { results } = await platform.db
      .prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at')
      .bind(pedido?.id)
      .all<Record<string, unknown>>();
    return results;
  }

  it('checkout grava um pagamento pending com o Pix e leva o pedido a awaiting_payment', async () => {
    const token = await criarPedido();

    const res = await checkout(token);

    expect(res.status).toBe(200);
    const [pagamento] = await pagamentosDoPedido(token);
    expect(pagamento).toMatchObject({
      status: 'pending',
      amount_cents: DOCUMENT_PRICE_CENTS,
      paid_at: null,
    });
    expect(pagamento.pix_copy_paste).toEqual(expect.any(String));
    const pedido = await linhaDoPedido(token);
    expect(pedido).toMatchObject({ status: 'awaiting_payment', email: EMAIL });
  });

  it('duas requisições simultâneas (as duas leem "sem pagamento"): uma cobrança só, mesmo Pix', async () => {
    const token = await criarPedido();
    provider.esperar = 2;

    const [a, b] = await Promise.all([checkout(token), checkout(token)]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await a.json()).toEqual(await b.json());
    // As duas chegaram ao gateway com a mesma chave; o UNIQUE barrou a segunda gravação.
    expect(provider.calls).toHaveLength(2);
    expect(new Set(provider.calls.map((c) => c.idempotencyKey)).size).toBe(1);
    expect(await pagamentosDoPedido(token)).toHaveLength(1);
  });

  it('cinco requisições simultâneas: ainda uma cobrança só', async () => {
    const token = await criarPedido();
    provider.esperar = 5;

    const respostas = await Promise.all(Array.from({ length: 5 }, () => checkout(token)));

    expect(respostas.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    const corpos = await Promise.all(respostas.map((r) => r.text()));
    expect(new Set(corpos).size).toBe(1);
    expect(await pagamentosDoPedido(token)).toHaveLength(1);
  });

  it('Pix venceu: nova cobrança com a chave seguinte, status continua awaiting_payment', async () => {
    const token = await criarPedido();
    await checkout(token);
    const pedido = await linhaDoPedido(token);

    clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS);
    const res = await checkout(token);

    expect(res.status).toBe(200);
    expect(provider.calls.map((c) => c.idempotencyKey)).toEqual([
      `${pedido?.id}:0`,
      `${pedido?.id}:1`,
    ]);
    const lista = await pagamentosDoPedido(token);
    expect(lista).toHaveLength(2);
    expect(lista.every((p) => p.status === 'pending')).toBe(true);
    expect((await linhaDoPedido(token))?.status).toBe('awaiting_payment');
  });

  it('gateway falhou: pedido awaiting_payment sem pagamento nem e-mail; a próxima tentativa funciona', async () => {
    const token = await criarPedido();
    provider.failWith = new PaymentProviderError('http_error', 503);

    const falha = await checkout(token);

    expect(falha.status).toBe(502);
    expect(await pagamentosDoPedido(token)).toHaveLength(0);
    expect(await linhaDoPedido(token)).toMatchObject({ status: 'awaiting_payment', email: null });

    provider.failWith = null;
    const ok = await checkout(token);

    expect(ok.status).toBe(200);
    expect(await pagamentosDoPedido(token)).toHaveLength(1);
    expect((await linhaDoPedido(token))?.email).toBe(EMAIL);
  });

  it('nenhuma linha de orders ou payments guarda o token do pedido', async () => {
    const token = await criarPedido();

    await checkout(token);

    const pedido = await linhaDoPedido(token);
    expect(JSON.stringify(pedido)).not.toContain(token);
    expect(JSON.stringify(await pagamentosDoPedido(token))).not.toContain(token);
  });

  it('pedido perto da limpeza (48 h - 35 min): 404 e nada gravado', async () => {
    const token = await criarPedido();
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS - (PIX_EXPIRATION_MINUTES + 5) * MINUTE_MS);

    const res = await checkout(token);

    expect(res.status).toBe(404);
    expect(await pagamentosDoPedido(token)).toHaveLength(0);
    expect(await linhaDoPedido(token)).toMatchObject({ status: 'draft', email: null });
  });

  it('checkout nunca deixa pedido nem pagamento em paid', async () => {
    const token = await criarPedido();

    for (let i = 0; i < 3; i++) {
      await checkout(token);
      clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS);
    }

    expect((await linhaDoPedido(token))?.status).toBe('awaiting_payment');
    const lista = await pagamentosDoPedido(token);
    expect(lista).toHaveLength(3);
    expect(lista.some((p) => p.status === 'paid' || p.paid_at !== null)).toBe(false);
  });
});
