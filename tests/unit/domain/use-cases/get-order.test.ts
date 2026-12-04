import { describe, expect, it } from 'vitest';
import {
  newDraftOrder,
  RETENTION_DAYS,
  UNPAID_RETENTION_HOURS,
  type Order,
} from '../../../../src/domain/orders';
import { generateToken, hashToken } from '../../../../src/domain/token';
import { findOrderByToken, getOrderSummary } from '../../../../src/domain/use-cases/get-order';
import { FakeClock } from '../../helpers/fake-clock';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { reciboFormData } from '../../../helpers/order-fixtures';

const CRIADO_EM = new Date('2026-12-03T15:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

async function setup(overrides: Partial<Order> = {}) {
  const orders = new InMemoryOrderRepository();
  const clock = new FakeClock(CRIADO_EM);
  const token = generateToken();
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(token),
      templateId: 'recibo',
      templateVersion: 3,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: CRIADO_EM,
    }),
    ...overrides,
  };
  orders.seed(order);
  return { orders, clock, token, order, deps: { orders, clock } };
}

describe('findOrderByToken', () => {
  it('acha o pedido pelo token (via hash)', async () => {
    const { orders, token, order } = await setup();

    const found = await findOrderByToken(token, orders);

    expect(found?.id).toBe(order.id);
  });

  it('token desconhecido (bem formado) devolve null', async () => {
    const { orders } = await setup();

    expect(await findOrderByToken(generateToken(), orders)).toBeNull();
  });

  it.each([
    ['vazio', ''],
    ['curto', 'abc'],
    ['com 44 caracteres', 'a'.repeat(44)],
    ['com caractere fora do base64url', `${'a'.repeat(42)}+`],
    ['com espaço', `${'a'.repeat(42)} `],
  ])('token mal formado (%s) devolve null sem ir ao banco', async (_, token) => {
    const { orders } = await setup();

    const found = await findOrderByToken(token, orders);

    expect(found).toBeNull();
    expect(orders.findByTokenHashCalls).toBe(0);
  });

  it('o próprio hash usado como token não acha o pedido', async () => {
    const { orders, order } = await setup();

    // O hash (64 hex) nem tem o formato de token; quem vazar o banco não abre o link.
    expect(await findOrderByToken(order.tokenHash, orders)).toBeNull();
  });
});

describe('getOrderSummary', () => {
  it('devolve só status, template, versão, preço e prazo', async () => {
    const { deps, token, order } = await setup();

    const summary = await getOrderSummary(token, deps);

    expect(summary).toEqual({
      status: 'draft',
      templateId: 'recibo',
      templateVersion: 3,
      priceCents: 990,
      // Não pago: o prazo real é 48 h depois da criação.
      expiresAt: new Date(order.createdAt.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS),
    });
  });

  it('pedido pago devolve expiresAt (30 dias) como prazo', async () => {
    const { deps, token, order } = await setup({ status: 'paid' });

    expect((await getOrderSummary(token, deps))?.expiresAt).toEqual(order.expiresAt);
  });

  it('nunca inclui formData nem email', async () => {
    const { deps, token } = await setup();

    const summary = await getOrderSummary(token, deps);

    expect(summary).not.toHaveProperty('formData');
    expect(summary).not.toHaveProperty('email');
    expect(summary).not.toHaveProperty('tokenHash');
    expect(JSON.stringify(summary)).not.toContain('Zzq');
  });

  it('devolve o status atual do pedido (ex.: paid)', async () => {
    const { deps, token } = await setup({ status: 'paid' });

    expect((await getOrderSummary(token, deps))?.status).toBe('paid');
  });

  it('pago: um instante antes dos 30 dias ainda mostra o status real', async () => {
    const { deps, token, clock } = await setup({ status: 'paid' });
    clock.advance(RETENTION_DAYS * DAY_MS - 1);

    expect((await getOrderSummary(token, deps))?.status).toBe('paid');
  });

  it.each(['draft', 'awaiting_payment'] as const)(
    '%s: 48 h menos 1 ms mostra o status real; em 48 h exatas, expired',
    async (status) => {
      const { deps, token, clock } = await setup({ status });
      clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS - 1);
      expect((await getOrderSummary(token, deps))?.status).toBe(status);

      clock.advance(1);
      expect((await getOrderSummary(token, deps))?.status).toBe('expired');
    },
  );

  it('no instante exato do vencimento mostra expired, mesmo antes do cron limpar', async () => {
    const { deps, token, clock } = await setup({ status: 'delivered' });
    clock.advance(RETENTION_DAYS * DAY_MS);

    expect((await getOrderSummary(token, deps))?.status).toBe('expired');
  });

  it('pedido já limpo pelo cron aparece como expired', async () => {
    const { deps, token } = await setup({ status: 'expired', formData: null, email: null });

    expect((await getOrderSummary(token, deps))?.status).toBe('expired');
  });

  it('token desconhecido devolve null', async () => {
    const { deps } = await setup();

    expect(await getOrderSummary(generateToken(), deps)).toBeNull();
  });

  it('token mal formado devolve null (sem lançar)', async () => {
    const { deps } = await setup();

    await expect(getOrderSummary('nao-e-um-token', deps)).resolves.toBeNull();
  });
});
