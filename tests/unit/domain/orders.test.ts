import { describe, expect, it } from 'vitest';
import {
  isAccessible,
  InvalidTransitionError,
  ORDER_STATUSES,
  RETENTION_DAYS,
  canTransition,
  computeExpiresAt,
  isExpired,
  newDraftOrder,
  retentionDeadline,
  UNPAID_RETENTION_HOURS,
  transition,
  type NewDraftOrderInput,
  type Order,
  type OrderStatus,
} from '../../../src/domain/orders';
import { FakeClock } from '../helpers/fake-clock';

const DAY_MS = 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * DAY_MS;
const HOUR_MS = 60 * 60 * 1000;
const FORTY_EIGHT_HOURS_MS = 48 * HOUR_MS;

/**
 * Matriz esperada escrita à mão (não derivada da implementação).
 * Qualquer par fora desta lista deve ser rejeitado.
 */
const VALID_TRANSITIONS: ReadonlyArray<readonly [OrderStatus, OrderStatus]> = [
  ['draft', 'awaiting_payment'],
  ['draft', 'expired'],
  ['awaiting_payment', 'paid'],
  ['awaiting_payment', 'expired'],
  ['paid', 'delivered'],
  ['paid', 'expired'],
  ['delivered', 'expired'],
];

const ALL_STATUSES: OrderStatus[] = ['draft', 'awaiting_payment', 'paid', 'delivered', 'expired'];

const ALL_PAIRS = ALL_STATUSES.flatMap((from) =>
  ALL_STATUSES.map((to) => ({
    from,
    to,
    allowed: VALID_TRANSITIONS.some(([f, t]) => f === from && t === to),
  })),
);

function draftInput(overrides: Partial<NewDraftOrderInput> = {}): NewDraftOrderInput {
  return {
    id: 'ord_teste_0001',
    tokenHash: 'a'.repeat(64),
    templateId: 'recibo',
    templateVersion: 1,
    // CPF fictício com dígito verificador válido (gerado, não pertence a ninguém).
    formData: { nome: 'Fulana de Teste', cpf: '529.982.247-25' },
    email: 'fulana@exemplo.test',
    priceCents: 990,
    now: new Date('2026-01-15T12:00:00.000Z'),
    ...overrides,
  };
}

describe('ORDER_STATUSES', () => {
  it('lista exatamente os cinco status do pedido, na ordem do fluxo', () => {
    expect([...ORDER_STATUSES]).toEqual(ALL_STATUSES);
  });
});

describe('máquina de estados do pedido', () => {
  it('a tabela de teste cobre os 25 pares de status, 7 deles válidos', () => {
    expect(ALL_PAIRS).toHaveLength(25);
    expect(ALL_PAIRS.filter((p) => p.allowed)).toHaveLength(7);
  });

  it.each(ALL_PAIRS)('canTransition($from -> $to) é $allowed', ({ from, to, allowed }) => {
    expect(canTransition(from, to)).toBe(allowed);
  });

  it.each(ALL_PAIRS.filter((p) => p.allowed))(
    'transition($from -> $to) devolve o novo status',
    ({ from, to }) => {
      expect(transition(from, to)).toBe(to);
    },
  );

  it.each(ALL_PAIRS.filter((p) => !p.allowed))(
    'transition($from -> $to) lança InvalidTransitionError',
    ({ from, to }) => {
      expect(() => transition(from, to)).toThrow(InvalidTransitionError);
    },
  );

  it('o erro de transição inválida informa origem e destino', () => {
    expect(() => transition('draft', 'paid')).toThrow(
      expect.objectContaining({
        name: 'InvalidTransitionError',
        from: 'draft',
        to: 'paid',
        message: expect.stringContaining('draft -> paid'),
      }),
    );
  });

  it('pedido em draft não pode pular direto para paid (pagamento só via awaiting_payment)', () => {
    expect(canTransition('draft', 'paid')).toBe(false);
  });

  it('pedido expirado é terminal: não volta para nenhum status', () => {
    for (const to of ALL_STATUSES) {
      expect(canTransition('expired', to)).toBe(false);
    }
  });
});

describe('computeExpiresAt', () => {
  it('o prazo de retenção é de 30 dias', () => {
    expect(RETENTION_DAYS).toBe(30);
  });

  it('expira exatamente 30 dias (em milissegundos) depois da criação', () => {
    const createdAt = new Date('2026-01-15T12:00:00.000Z');

    const expiresAt = computeExpiresAt(createdAt);

    expect(expiresAt.toISOString()).toBe('2026-02-14T12:00:00.000Z');
    expect(expiresAt.getTime() - createdAt.getTime()).toBe(THIRTY_DAYS_MS);
  });

  it('atravessa a virada de ano corretamente', () => {
    const expiresAt = computeExpiresAt(new Date('2026-12-20T23:59:59.999Z'));

    expect(expiresAt.toISOString()).toBe('2027-01-19T23:59:59.999Z');
  });

  it('atravessa fevereiro de ano bissexto corretamente', () => {
    const expiresAt = computeExpiresAt(new Date('2028-02-10T00:00:00.000Z'));

    expect(expiresAt.toISOString()).toBe('2028-03-11T00:00:00.000Z');
  });

  it('não altera a data de criação recebida', () => {
    const createdAt = new Date('2026-01-15T12:00:00.000Z');

    computeExpiresAt(createdAt);

    expect(createdAt.toISOString()).toBe('2026-01-15T12:00:00.000Z');
  });
});

describe('isExpired: pedido pago, prazo de 30 dias com relógio falso', () => {
  function createdNow() {
    const clock = new FakeClock('2026-03-01T08:30:00.000Z');
    const order: Order = { ...newDraftOrder(draftInput({ now: clock.now() })), status: 'paid' };
    return { clock, order };
  }

  it('logo após a criação o pedido não expirou', () => {
    const { clock, order } = createdNow();

    expect(isExpired(order, clock.now())).toBe(false);
  });

  it('um dia antes de vencer o pedido ainda não expirou', () => {
    const { clock, order } = createdNow();

    clock.advance(THIRTY_DAYS_MS - DAY_MS);

    expect(isExpired(order, clock.now())).toBe(false);
  });

  it('30 dias menos 1 ms depois o pedido ainda não expirou', () => {
    const { clock, order } = createdNow();

    clock.advance(THIRTY_DAYS_MS - 1);

    expect(isExpired(order, clock.now())).toBe(false);
  });

  it('exatamente 30 dias depois o pedido expirou', () => {
    const { clock, order } = createdNow();

    clock.advance(THIRTY_DAYS_MS);

    expect(isExpired(order, clock.now())).toBe(true);
  });

  it('depois do prazo continua expirado', () => {
    const { clock, order } = createdNow();

    clock.advance(THIRTY_DAYS_MS + 10 * DAY_MS);

    expect(isExpired(order, clock.now())).toBe(true);
  });

  it('o prazo é fixado na criação: avançar o relógio não muda expiresAt', () => {
    const { clock, order } = createdNow();
    const expiresBefore = order.expiresAt.toISOString();

    clock.advance(10 * DAY_MS);

    expect(order.expiresAt.toISOString()).toBe(expiresBefore);
  });
});

describe('isExpired e retentionDeadline: pedido não pago vence em 48 h', () => {
  const CREATED = '2026-03-01T08:30:00.000Z';
  function created(status: OrderStatus) {
    const clock = new FakeClock(CREATED);
    const order: Order = { ...newDraftOrder(draftInput({ now: clock.now() })), status };
    return { clock, order };
  }

  it('a constante é 48', () => {
    expect(UNPAID_RETENTION_HOURS).toBe(48);
  });

  it.each(['draft', 'awaiting_payment'] as const)(
    '%s: 48 h menos 1 ms ainda não venceu; em 48 h exatas venceu',
    (status) => {
      const { clock, order } = created(status);

      clock.advance(FORTY_EIGHT_HOURS_MS - 1);
      expect(isExpired(order, clock.now())).toBe(false);

      clock.advance(1);
      expect(isExpired(order, clock.now())).toBe(true);
    },
  );

  it.each(['draft', 'awaiting_payment'] as const)('%s: prazo é criação + 48 h', (status) => {
    const { order } = created(status);

    expect(retentionDeadline(order).getTime()).toBe(
      order.createdAt.getTime() + FORTY_EIGHT_HOURS_MS,
    );
  });

  it.each(['paid', 'delivered'] as const)('%s: prazo é expiresAt (48 h não vencem)', (status) => {
    const { clock, order } = created(status);

    clock.advance(FORTY_EIGHT_HOURS_MS);

    expect(retentionDeadline(order)).toEqual(order.expiresAt);
    expect(isExpired(order, clock.now())).toBe(false);
  });

  it('não pago com expiresAt antes das 48 h usa o que vier primeiro', () => {
    const { order } = created('draft');
    const early = new Date(order.createdAt.getTime() + HOUR_MS);

    expect(retentionDeadline({ ...order, expiresAt: early })).toEqual(early);
  });

  it('status expired é sempre vencido, mesmo antes do prazo', () => {
    const { clock, order } = created('expired');

    expect(isExpired(order, clock.now())).toBe(true);
  });
});

describe('isAccessible: regra única da prévia, da entrega e do download', () => {
  const CREATED = '2026-03-01T08:30:00.000Z';
  function created(overrides: Partial<Order> = {}) {
    const clock = new FakeClock(CREATED);
    const order: Order = { ...newDraftOrder(draftInput({ now: clock.now() })), ...overrides };
    return { clock, order };
  }

  it.each(['draft', 'awaiting_payment', 'paid', 'delivered'] as const)(
    '%s dentro do prazo e com dados: acessível',
    (status) => {
      const { clock, order } = created({ status });
      expect(isAccessible(order, clock.now())).toBe(true);
    },
  );

  it('expired: nunca acessível', () => {
    const { clock, order } = created({ status: 'expired' });
    expect(isAccessible(order, clock.now())).toBe(false);
  });

  it('dados já apagados (formData null): não acessível', () => {
    const { clock, order } = created({ status: 'paid', formData: null });
    expect(isAccessible(order, clock.now())).toBe(false);
  });

  it('pago: acessível até 30 dias menos 1 ms; em 30 dias exatos, não', () => {
    const { clock, order } = created({ status: 'delivered' });
    clock.advance(THIRTY_DAYS_MS - 1);
    expect(isAccessible(order, clock.now())).toBe(true);
    clock.advance(1);
    expect(isAccessible(order, clock.now())).toBe(false);
  });

  it('não pago: deixa de ser acessível em 48 h', () => {
    const { clock, order } = created({ status: 'awaiting_payment' });
    clock.advance(FORTY_EIGHT_HOURS_MS);
    expect(isAccessible(order, clock.now())).toBe(false);
  });
});

describe('newDraftOrder', () => {
  it('cria o pedido em draft, sem PDF e com os dados recebidos', () => {
    const input = draftInput();

    const order = newDraftOrder(input);

    expect(order).toEqual({
      id: 'ord_teste_0001',
      tokenHash: 'a'.repeat(64),
      emailTokenHash: null,
      templateId: 'recibo',
      templateVersion: 1,
      formData: { nome: 'Fulana de Teste', cpf: '529.982.247-25' },
      email: 'fulana@exemplo.test',
      priceCents: 990,
      status: 'draft',
      pdfKey: null,
      createdAt: new Date('2026-01-15T12:00:00.000Z'),
      expiresAt: new Date('2026-02-14T12:00:00.000Z'),
    });
  });

  it('grava a template_version recebida (ex.: versão 3)', () => {
    const order = newDraftOrder(draftInput({ templateVersion: 3 }));

    expect(order.templateVersion).toBe(3);
  });

  it('aceita pedido sem e-mail (email null)', () => {
    const order = newDraftOrder(draftInput({ email: null }));

    expect(order.email).toBeNull();
  });

  it('aceita preço zero', () => {
    const order = newDraftOrder(draftInput({ priceCents: 0 }));

    expect(order.priceCents).toBe(0);
  });

  it('expiresAt é calculado a partir do now recebido', () => {
    const now = new Date('2026-07-01T00:00:00.000Z');

    const order = newDraftOrder(draftInput({ now }));

    expect(order.createdAt).toEqual(now);
    expect(order.expiresAt).toEqual(computeExpiresAt(now));
  });

  it.each([
    { caso: 'negativo', priceCents: -1 },
    { caso: 'não inteiro', priceCents: 9.9 },
    { caso: 'NaN', priceCents: Number.NaN },
    { caso: 'Infinity', priceCents: Number.POSITIVE_INFINITY },
  ])('recusa priceCents $caso com RangeError', ({ priceCents }) => {
    expect(() => newDraftOrder(draftInput({ priceCents }))).toThrow(RangeError);
  });

  it.each([
    { caso: 'zero', templateVersion: 0 },
    { caso: 'negativa', templateVersion: -1 },
    { caso: 'não inteira', templateVersion: 1.5 },
    { caso: 'NaN', templateVersion: Number.NaN },
  ])('recusa templateVersion $caso com RangeError', ({ templateVersion }) => {
    expect(() => newDraftOrder(draftInput({ templateVersion }))).toThrow(RangeError);
  });
});
