import { afterEach, describe, expect, it, vi } from 'vitest';
import { newDraftOrder, RETENTION_DAYS, type Order } from '../../../../src/domain/orders';
import { generateToken, hashToken, isValidTokenFormat } from '../../../../src/domain/token';
import {
  buildOrderLinkMessage,
  escapeHtml,
  formatDeadline,
  ORDER_LINK_SUBJECT,
  orderLink,
  sendOrderLink,
  type SendOrderLinkDeps,
} from '../../../../src/domain/use-cases/send-order-link';
import { MARCADORES_PESSOAIS, reciboFormData } from '../../../helpers/order-fixtures';
import { FakeClock } from '../../helpers/fake-clock';
import { FakeMailer, tokenFromMessage } from '../../helpers/fake-mailer';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';

const AGORA = '2026-12-04T15:00:00.000Z';
const SITE = 'https://docgen.example';
const EMAIL = 'zzq.ficticio@example.com';
const DAY_MS = 24 * 60 * 60 * 1000;

async function setup(overrides: Partial<Order> = {}) {
  const tabToken = generateToken();
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(tabToken),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: EMAIL,
      priceCents: 990,
      now: new Date(AGORA),
    }),
    status: 'paid',
    ...overrides,
  };
  const orders = new InMemoryOrderRepository();
  orders.seed(order);
  const mailer = new FakeMailer();
  const clock = new FakeClock(AGORA);
  const deps: SendOrderLinkDeps = { orders, mailer, clock, siteUrl: SITE };
  return { order, orders, mailer, clock, deps, tabToken };
}

describe('sendOrderLink', () => {
  it('pedido pago: manda um e-mail com um token novo, diferente do da aba, e grava só o hash', async () => {
    const t = await setup();

    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'sent' });

    const message = t.mailer.only();
    expect(message.to).toBe(EMAIL);
    expect(message.subject).toBe(ORDER_LINK_SUBJECT);
    const token = tokenFromMessage(message);
    expect(isValidTokenFormat(token)).toBe(true);
    expect(token).not.toBe(t.tabToken);
    const stored = await t.orders.findById(t.order.id);
    expect(stored?.emailTokenHash).toBe(await hashToken(token));
    // O token puro não está em lugar nenhum do pedido gravado.
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('o token do e-mail e o da aba acham o mesmo pedido', async () => {
    const t = await setup();
    await sendOrderLink(t.order.id, t.deps);
    const token = tokenFromMessage(t.mailer.only());

    const byEmail = await t.orders.findByTokenHash(await hashToken(token));
    const byTab = await t.orders.findByTokenHash(await hashToken(t.tabToken));

    expect(byEmail?.id).toBe(t.order.id);
    expect(byTab?.id).toBe(t.order.id);
  });

  it('pedido entregue também recebe o e-mail', async () => {
    const t = await setup({ status: 'delivered', pdfKey: 'pdf/x' });

    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'sent' });
  });

  it('segunda chamada não manda outro e-mail (já tem token)', async () => {
    const t = await setup();
    await sendOrderLink(t.order.id, t.deps);

    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'already_sent' });
    expect(t.mailer.attempts).toBe(1);
  });

  it('duas chamadas ao mesmo tempo: o compare-and-set deixa uma só mandar', async () => {
    const t = await setup();

    const results = await Promise.all([
      sendOrderLink(t.order.id, t.deps),
      sendOrderLink(t.order.id, t.deps),
    ]);

    expect(results.map((r) => r.outcome).sort()).toEqual(['already_sent', 'sent']);
    expect(t.mailer.sent).toHaveLength(1);
  });

  it.each<[string, Partial<Order>]>([
    ['draft', { status: 'draft' }],
    ['awaiting_payment', { status: 'awaiting_payment' }],
    ['expired', { status: 'expired', formData: null, email: null }],
    ['sem e-mail', { email: null }],
    ['sem dados (apagado)', { formData: null }],
  ])('não elegível (%s): não grava token nem manda', async (_, overrides) => {
    const t = await setup(overrides);

    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'not_eligible' });
    expect(t.mailer.attempts).toBe(0);
    expect((await t.orders.findById(t.order.id))?.emailTokenHash).toBeNull();
  });

  it('pedido inexistente: not_eligible', async () => {
    const t = await setup();

    expect(await sendOrderLink(crypto.randomUUID(), t.deps)).toEqual({ outcome: 'not_eligible' });
  });

  it('pedido pago, mas vencido (30 dias): not_eligible', async () => {
    const t = await setup();
    t.clock.advance(RETENTION_DAYS * DAY_MS);

    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'not_eligible' });
    expect(t.mailer.attempts).toBe(0);
  });

  it('falha no provedor: failed com a causa; o token fica gravado e não há segunda tentativa', async () => {
    const t = await setup();
    const err = new Error('boom');
    t.mailer.failWith = err;

    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'failed', cause: err });
    expect((await t.orders.findById(t.order.id))?.emailTokenHash).not.toBeNull();

    t.mailer.failWith = null;
    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'already_sent' });
    expect(t.mailer.sent).toHaveLength(0);
  });

  it('banco fora ao gravar o token: rejeita (quem chama loga) e não manda', async () => {
    const t = await setup();
    t.orders.failOnSetEmailTokenHash = new Error('D1_ERROR');

    await expect(sendOrderLink(t.order.id, t.deps)).rejects.toThrow('D1_ERROR');
    expect(t.mailer.attempts).toBe(0);
  });

  it('usa o gerador de token injetado', async () => {
    const t = await setup();
    const fixed = generateToken();

    await sendOrderLink(t.order.id, { ...t.deps, newToken: () => fixed });

    expect(tokenFromMessage(t.mailer.only())).toBe(fixed);
  });

  it('a mensagem não tem nenhum dado do formulário (marcadores, CPF, valor) nem o e-mail no corpo', async () => {
    const t = await setup();
    await sendOrderLink(t.order.id, t.deps);
    const { text, html, subject } = t.mailer.only();
    const body = `${subject}\n${text}\n${html}`;

    for (const marcador of [...MARCADORES_PESSOAIS, EMAIL, '1.500,00', '150000']) {
      expect(body).not.toContain(marcador);
    }
  });

  it('mensagem: link, prazo real do pedido e chave de idempotência por pedido', async () => {
    const t = await setup();
    await sendOrderLink(t.order.id, t.deps);
    const message = t.mailer.only();
    const token = tokenFromMessage(message);

    // Criado em 04/12 15:00 UTC → apagado em 03/01 15:00 UTC = 12:00 em Brasília.
    expect(message.text).toContain('03/01/2027 às 12:00 (horário de Brasília)');
    expect(message.text).toContain(`${SITE}/pedido/#${token}`);
    expect(message.html).toContain(`href="${SITE}/pedido/#${token}"`);
    expect(message.idempotencyKey).toBe(`order-link/${t.order.id}`);
    // O e-mail sai antes do PDF: não promete documento "pronto".
    expect(message.subject).toContain('Pagamento confirmado');
    expect(message.text).toContain('Seu documento fica disponível neste link:');
    for (const body of [message.subject, message.text, message.html]) {
      expect(body).not.toContain('pronto');
    }
  });
});

describe('buildOrderLinkMessage', () => {
  it('escapa o que é interpolado no HTML (sem injeção)', () => {
    const message = buildOrderLinkMessage({
      to: EMAIL,
      link: 'https://x.example/pedido/#"><script>alert(1)</script>',
      deadline: new Date(AGORA),
      orderId: 'o1',
    });

    expect(message.html).not.toContain('<script>');
    expect(message.html).not.toContain('"><script');
    expect(message.html).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('o HTML só tem um link, o nosso', () => {
    const message = buildOrderLinkMessage({
      to: EMAIL,
      link: `${SITE}/pedido/#${generateToken()}`,
      deadline: new Date(AGORA),
      orderId: 'o1',
    });

    expect(message.html.match(/<a /g)).toHaveLength(1);
    expect(message.html).not.toMatch(/<img|<script|<iframe|<form/i);
  });
});

describe('helpers da mensagem', () => {
  it('orderLink tira a barra final da origem', () => {
    expect(orderLink('https://x.example/', 'abc')).toBe('https://x.example/pedido/#abc');
  });

  it('escapeHtml escapa os 5 caracteres especiais', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });

  it('formatDeadline usa o horário de Brasília, não o do servidor', () => {
    expect(formatDeadline(new Date('2027-01-01T02:30:00.000Z'))).toBe(
      '31/12/2026 às 23:30 (horário de Brasília)',
    );
  });
});

describe('sendOrderLink: token do e-mail', () => {
  it('propriedade: em 50 pedidos, cada token do e-mail tem 32 bytes, é único e nunca é o da aba', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const t = await setup();
      await sendOrderLink(t.order.id, t.deps);
      const token = tokenFromMessage(t.mailer.only());

      expect(isValidTokenFormat(token)).toBe(true);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
      expect(token).not.toBe(t.tabToken);
      expect(seen.has(token)).toBe(false);
      seen.add(token);
    }
  });

  it('pedido delivered que já tem o hash do e-mail: already_sent, sem trocar o hash nem mandar', async () => {
    const existing = await hashToken(generateToken());
    const t = await setup({ status: 'delivered', pdfKey: 'pdf/x', emailTokenHash: existing });

    expect(await sendOrderLink(t.order.id, t.deps)).toEqual({ outcome: 'already_sent' });
    expect(t.mailer.attempts).toBe(0);
    expect((await t.orders.findById(t.order.id))?.emailTokenHash).toBe(existing);
  });

  it('gerador devolve token mal formado: rejeita antes de gravar e de mandar', async () => {
    const t = await setup();

    await expect(sendOrderLink(t.order.id, { ...t.deps, newToken: () => 'curto' })).rejects.toThrow(
      TypeError,
    );
    expect(t.mailer.attempts).toBe(0);
    expect((await t.orders.findById(t.order.id))?.emailTokenHash).toBeNull();
  });

  it('o hash gravado não abre nenhum outro pedido do repositório', async () => {
    const t = await setup();
    const other = await setup();
    t.orders.seed(other.order);
    await sendOrderLink(t.order.id, t.deps);
    const token = tokenFromMessage(t.mailer.only());

    const found = await t.orders.findByTokenHash(await hashToken(token));

    expect(found?.id).toBe(t.order.id);
    expect(found?.id).not.toBe(other.order.id);
  });
});

describe('sendOrderLink: link exato', () => {
  it.each([SITE, `${SITE}/`, `${SITE}///`])(
    'origem "%s" → a linha do link no texto é exatamente <origem>/pedido/#<token>, sem barra dupla',
    async (siteUrl) => {
      const t = await setup();
      await sendOrderLink(t.order.id, { ...t.deps, siteUrl });
      const message = t.mailer.only();
      const token = tokenFromMessage(message);

      const linkLine = message.text.split('\n').find((l) => l.includes('/pedido/#'));

      expect(linkLine).toBe(`https://docgen.example/pedido/#${token}`);
      expect(linkLine?.replace('https://', '')).not.toContain('//');
      expect(message.html).toContain(`href="https://docgen.example/pedido/#${token}"`);
    },
  );

  it('o token só aparece no fragmento: nada de ?token= nem token no caminho', async () => {
    const t = await setup();
    await sendOrderLink(t.order.id, t.deps);
    const message = t.mailer.only();
    const token = tokenFromMessage(message);

    for (const body of [message.text, message.html]) {
      const occurrences = body.split(token).length - 1;
      expect(body).not.toContain(`?token=`);
      expect(body).not.toContain(`/${token}`);
      // Texto: 1 vez; HTML: no href e no endereço para copiar.
      expect(occurrences).toBe(body === message.text ? 1 : 2);
      expect(body.split(`#${token}`).length - 1).toBe(occurrences);
    }
  });
});

describe('sendOrderLink: prazo no fuso de Brasília perto da meia-noite', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Criação + 30 dias; Brasília = UTC-3 (sem horário de verão desde 2019).
  it.each([
    ['2026-12-05T02:59:00.000Z', '03/01/2027 às 23:59 (horário de Brasília)'],
    ['2026-12-05T03:00:00.000Z', '04/01/2027 às 00:00 (horário de Brasília)'],
    ['2026-12-05T03:01:00.000Z', '04/01/2027 às 00:01 (horário de Brasília)'],
    ['2026-12-02T02:30:00.000Z', '31/12/2026 às 23:30 (horário de Brasília)'],
    ['2026-12-02T03:00:00.000Z', '01/01/2027 às 00:00 (horário de Brasília)'],
  ])(
    'pedido criado em %s (relógio da máquina em outro dia) → "%s"',
    async (createdAt, expected) => {
      // O relógio do sistema (fake) fica num dia bem diferente: o prazo vem do pedido, não dele.
      vi.useFakeTimers({ now: new Date('2030-06-15T12:00:00.000Z'), toFake: ['Date'] });
      const t = await setup({
        createdAt: new Date(createdAt),
        expiresAt: new Date(new Date(createdAt).getTime() + RETENTION_DAYS * DAY_MS),
      });
      t.clock.set(createdAt);

      await sendOrderLink(t.order.id, t.deps);
      const { text, html } = t.mailer.only();

      expect(text).toContain(`disponível até ${expected}.`);
      expect(html).toContain(`disponível até ${expected}.`);
    },
  );

  it('propriedade: em cada minuto cheio de 48 h, a hora formatada é 00-23 e bate com UTC-3', () => {
    const start = Date.parse('2026-12-31T00:00:00.000Z');
    for (let m = 0; m < 48 * 60; m += 1) {
      const date = new Date(start + m * 60_000);
      const brt = new Date(date.getTime() - 3 * 60 * 60 * 1000);
      const pad = (n: number) => String(n).padStart(2, '0');
      const expected =
        `${pad(brt.getUTCDate())}/${pad(brt.getUTCMonth() + 1)}/${brt.getUTCFullYear()} às ` +
        `${pad(brt.getUTCHours())}:${pad(brt.getUTCMinutes())} (horário de Brasília)`;

      expect(formatDeadline(date)).toBe(expected);
    }
  });
});

describe('buildOrderLinkMessage: HTML escapado', () => {
  it.each([
    'https://x.example/pedido/#a&b',
    "https://x.example/pedido/#'onmouseover='alert(1)",
    'https://x.example/pedido/#</a><img src=x onerror=alert(1)>',
    'javascript:alert(1)//pedido/#x',
  ])('link hostil "%s" não abre tag nem atributo novo', (link) => {
    const message = buildOrderLinkMessage({
      to: EMAIL,
      link,
      deadline: new Date(AGORA),
      orderId: 'o1',
    });

    expect(message.html).toContain(`href="${escapeHtml(link)}"`);
    expect(message.html.match(/<a /g)).toHaveLength(1);
    expect(message.html).not.toMatch(/<img/i);
    // O valor do href não tem aspas, < nem > crus: o atributo não fecha antes da hora.
    expect(message.html).toMatch(/<a href="[^"'<>]*">abrir o meu documento<\/a><\/p>/);
  });

  it('o destinatário vai só no campo to: nunca no assunto, no texto nem no HTML', () => {
    const to = 'zzq"<b>@example.com';
    const message = buildOrderLinkMessage({
      to,
      link: `${SITE}/pedido/#${generateToken()}`,
      deadline: new Date(AGORA),
      orderId: 'o1',
    });

    expect(message.to).toBe(to);
    for (const body of [message.subject, message.text, message.html]) {
      expect(body).not.toContain('zzq');
    }
  });
});
