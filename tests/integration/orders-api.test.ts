import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { buildDeps } from '../../src/api/deps';
import { hashToken } from '../../src/domain/token';
import { FakeCaptcha, reciboFormData } from '../helpers/order-fixtures';
import { createTestPlatform } from './helpers/d1';
import { DOCUMENT_PRICE_CENTS } from '../../src/domain/pricing';

/**
 * POST e GET de pedido pela API, com o composition root de verdade (D1OrderRepository
 * no D1 do workerd local). Só o captcha é falso: nada de rede real.
 */
describe('API de pedidos com D1 real', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let api: ReturnType<typeof createApi>;

  beforeAll(async () => {
    platform = await createTestPlatform();
    api = createApi((env) => ({ ...buildDeps(env), captcha: new FakeCaptcha('ok') }));
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  async function criarPedido() {
    const res = await api.request(
      '/api/orders',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          templateId: 'recibo',
          formData: reciboFormData(),
          captchaToken: 'captcha-token-de-teste',
        }),
      },
      platform.env,
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { token: string }).token;
  }

  it('POST cria o pedido e GET /current com o token devolve o resumo', async () => {
    const token = await criarPedido();

    const res = await api.request(
      '/api/orders/current',
      { headers: { authorization: `Bearer ${token}` } },
      platform.env,
    );

    expect(res.status).toBe(200);
    const summary = (await res.json()) as Record<string, unknown>;
    expect(summary).toMatchObject({
      status: 'draft',
      templateId: 'recibo',
      templateVersion: 1,
      priceCents: DOCUMENT_PRICE_CENTS,
    });
    expect(new Date(String(summary.expiresAt)).toISOString()).toBe(summary.expiresAt);
    expect(summary).not.toHaveProperty('formData');
  });

  it('a linha gravada tem o hash do token (não o token) e o form_data normalizado', async () => {
    const token = await criarPedido();

    const row = await platform.db
      .prepare('SELECT * FROM orders WHERE token_hash = ?')
      .bind(await hashToken(token))
      .first<Record<string, unknown>>();

    expect(row).not.toBeNull();
    expect(Object.values(row!).map(String)).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row!.status).toBe('draft');
    expect(row!.email).toBeNull();
    const formData = JSON.parse(String(row!.form_data)) as Record<string, unknown>;
    expect(formData.payerDocument).toBe('52998224725');
    expect(formData.receiverDocument).toBe('11144477735');
  });

  it('GET /current com token desconhecido responde 404 not_found', async () => {
    await criarPedido();

    const res = await api.request(
      '/api/orders/current',
      { headers: { authorization: `Bearer ${'A'.repeat(43)}` } },
      platform.env,
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});
