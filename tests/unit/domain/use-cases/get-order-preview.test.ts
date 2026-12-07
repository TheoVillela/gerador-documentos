import { describe, expect, it, vi } from 'vitest';
import {
  newDraftOrder,
  ORDER_STATUSES,
  RETENTION_DAYS,
  UNPAID_RETENTION_HOURS,
  type Order,
} from '../../../../src/domain/orders';
import type { DocumentTemplate, TemplateCatalog } from '../../../../src/domain/templates';
import { generateToken, hashToken } from '../../../../src/domain/token';
import { getOrderPreview } from '../../../../src/domain/use-cases/get-order-preview';
import { FakeClock } from '../../helpers/fake-clock';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { reciboFormData } from '../../../helpers/order-fixtures';

const CRIADO_EM = new Date('2026-12-03T15:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PDF = new Uint8Array([1, 2, 3]);

function fakeTemplate(version: number): DocumentTemplate {
  return {
    meta: { id: 'recibo', version, name: 'Recibo', description: '', priceCents: 990 },
    fields: [],
    schema: {} as DocumentTemplate['schema'],
    generate: vi.fn(async () => PDF),
  };
}

async function setup(overrides: Partial<Order> = {}) {
  const orders = new InMemoryOrderRepository();
  const clock = new FakeClock(CRIADO_EM);
  const v1 = fakeTemplate(1);
  const v2 = fakeTemplate(2);
  const templates: TemplateCatalog = {
    latest: () => v2,
    get: (id, version) => (id === 'recibo' ? ({ 1: v1, 2: v2 }[version] ?? null) : null),
  };
  const token = generateToken();
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(token),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: null,
      priceCents: 990,
      now: CRIADO_EM,
    }),
    ...overrides,
  };
  orders.seed(order);
  return { token, order, clock, v1, v2, deps: { orders, clock, templates } };
}

describe('getOrderPreview', () => {
  it('gera a prévia com a versão gravada no pedido, preview: true e createdAt do relógio', async () => {
    const { token, order, deps, v1, v2 } = await setup();

    const result = await getOrderPreview(token, deps);

    expect(result).toEqual({
      ok: true,
      pdf: PDF,
      filename: 'recibo-previa.pdf',
      orderId: order.id,
      templateId: 'recibo',
    });
    expect(v1.generate).toHaveBeenCalledWith(order.formData, {
      preview: true,
      createdAt: CRIADO_EM,
    });
    expect(v2.generate).not.toHaveBeenCalled();
  });

  it.each([
    ['vazio', ''],
    ['mal formado', 'abc'],
  ])('token %s → not_found', async (_, token) => {
    const { deps } = await setup();
    expect(await getOrderPreview(token, deps)).toEqual({ ok: false, error: 'not_found' });
  });

  it('token desconhecido → not_found', async () => {
    const { deps } = await setup();
    expect(await getOrderPreview(generateToken(), deps)).toEqual({
      ok: false,
      error: 'not_found',
    });
  });

  it('pedido vencido (cron ainda não limpou) → not_found', async () => {
    const { token, deps, clock } = await setup();
    clock.set(new Date(CRIADO_EM.getTime() + RETENTION_DAYS * DAY_MS));
    expect(await getOrderPreview(token, deps)).toEqual({ ok: false, error: 'not_found' });
  });

  it('status expired → not_found', async () => {
    const { token, deps } = await setup({ status: 'expired' });
    expect(await getOrderPreview(token, deps)).toEqual({ ok: false, error: 'not_found' });
  });

  it('dados já apagados → not_found', async () => {
    const { token, deps } = await setup({ formData: null });
    expect(await getOrderPreview(token, deps)).toEqual({ ok: false, error: 'not_found' });
  });

  it('versão gravada sem template no registro → preview_failed com o id do pedido', async () => {
    const { token, order, deps } = await setup({ templateVersion: 9 });

    const result = await getOrderPreview(token, deps);

    expect(result).toEqual({
      ok: false,
      error: 'preview_failed',
      orderId: order.id,
      cause: expect.any(Error),
    });
  });

  describe('status do pedido', () => {
    // Decisão atual do código: só `expired` (ou prazo vencido) bloqueia a prévia.
    // Pedido pago ou entregue continua vendo a prévia até a limpeza de 30 dias.
    it.each(ORDER_STATUSES.filter((s) => s !== 'expired'))(
      'pedido em %s dentro do prazo → gera a prévia',
      async (status) => {
        const { token, deps } = await setup({ status });

        const result = await getOrderPreview(token, deps);

        expect(result.ok).toBe(true);
      },
    );
  });

  describe('limite do prazo de retenção (relógio falso)', () => {
    it('pago: 1 ms antes de expiresAt → ainda gera a prévia', async () => {
      const { token, order, deps, clock } = await setup({ status: 'paid' });
      clock.set(new Date(order.expiresAt.getTime() - 1));

      expect((await getOrderPreview(token, deps)).ok).toBe(true);
    });

    it('pago: exatamente em expiresAt → not_found (vence no instante)', async () => {
      const { token, order, deps, clock } = await setup({ status: 'paid' });
      clock.set(order.expiresAt);

      expect(await getOrderPreview(token, deps)).toEqual({ ok: false, error: 'not_found' });
    });

    it.each(['draft', 'awaiting_payment'] as const)(
      '%s: 48 h menos 1 ms gera a prévia; em 48 h exatas, not_found',
      async (status) => {
        const { token, deps, clock } = await setup({ status });
        clock.set(new Date(CRIADO_EM.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS - 1));
        expect((await getOrderPreview(token, deps)).ok).toBe(true);

        clock.advance(1);
        expect(await getOrderPreview(token, deps)).toEqual({ ok: false, error: 'not_found' });
      },
    );

    it('pedido vencido não chega a gerar o PDF', async () => {
      const { token, order, deps, clock, v1 } = await setup();
      clock.set(order.expiresAt);

      await getOrderPreview(token, deps);

      expect(v1.generate).not.toHaveBeenCalled();
    });
  });

  it('dados apagados não chegam a gerar o PDF (nem com formData null)', async () => {
    const { token, deps, v1 } = await setup({ formData: null });

    await getOrderPreview(token, deps);

    expect(v1.generate).not.toHaveBeenCalled();
  });

  it('pedido gravado na v2 usa a v2', async () => {
    const { token, deps, v1, v2 } = await setup({ templateVersion: 2 });

    await getOrderPreview(token, deps);

    expect(v2.generate).toHaveBeenCalledOnce();
    expect(v1.generate).not.toHaveBeenCalled();
  });

  it('createdAt do PDF é o "agora" do relógio no momento da prévia, não a criação do pedido', async () => {
    // Pago: dentro dos 30 dias (não pago já teria vencido em 48 h).
    const { token, deps, clock, v1 } = await setup({ status: 'paid' });
    clock.advance(5 * DAY_MS + 1234);

    await getOrderPreview(token, deps);

    expect(v1.generate).toHaveBeenCalledWith(expect.anything(), {
      preview: true,
      createdAt: new Date(CRIADO_EM.getTime() + 5 * DAY_MS + 1234),
    });
  });

  it('sempre pede a prévia (preview: true), nunca o PDF final', async () => {
    const { token, deps, v1 } = await setup({ status: 'paid' });

    await getOrderPreview(token, deps);

    expect(vi.mocked(v1.generate).mock.calls[0]?.[1]).toMatchObject({ preview: true });
  });

  it('o nome do arquivo vem do id do template (pedido de pagador "Zzqpagador" → recibo-previa.pdf)', async () => {
    const { token, deps } = await setup();

    const result = await getOrderPreview(token, deps);

    expect(result.ok && result.filename).toBe('recibo-previa.pdf');
  });

  it('falha na geração (ex.: ZodError de dado antigo) → preview_failed com a causa original', async () => {
    const { token, order, deps, v1 } = await setup();
    const failure = new Error('falha simulada');
    vi.mocked(v1.generate).mockRejectedValueOnce(failure);

    expect(await getOrderPreview(token, deps)).toEqual({
      ok: false,
      error: 'preview_failed',
      orderId: order.id,
      cause: failure,
    });
  });

  it('falha do banco na busca é propagada (vai para o tratador global da API)', async () => {
    const { token, deps } = await setup();
    const failure = new Error('D1 fora do ar');
    vi.spyOn(deps.orders, 'findByTokenHash').mockRejectedValueOnce(failure);

    await expect(getOrderPreview(token, deps)).rejects.toBe(failure);
  });

  it('token mal formado não consulta o banco', async () => {
    const { deps } = await setup();

    await getOrderPreview('x'.repeat(10_000), deps);

    expect(deps.orders.findByTokenHashCalls).toBe(0);
  });
});
