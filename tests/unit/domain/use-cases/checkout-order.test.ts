import { describe, expect, it } from 'vitest';
import { newDraftOrder, UNPAID_RETENTION_HOURS, type Order } from '../../../../src/domain/orders';
import { PIX_EXPIRATION_MINUTES } from '../../../../src/domain/payments/payment';
import { PaymentProviderError } from '../../../../src/domain/payments/provider';
import { generateToken, hashToken } from '../../../../src/domain/token';
import {
  checkoutOrder,
  PIX_REUSE_MIN_REMAINING_MS,
  type CheckoutOrderInput,
} from '../../../../src/domain/use-cases/checkout-order';
import { templates } from '../../../../src/templates';
import { FakeClock } from '../../helpers/fake-clock';
import { FakePaymentProvider } from '../../helpers/fake-payment-provider';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../../helpers/in-memory-payment-repository';
import { FakeCaptcha, reciboFormData } from '../../../helpers/order-fixtures';

const AGORA = '2026-12-04T15:00:00.000Z';
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const EMAIL = 'zzq.ficticio@example.com';

async function setup(orderOverrides: Partial<Order> = {}) {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository();
  const captcha = new FakeCaptcha('ok');
  const clock = new FakeClock(AGORA);
  const provider = new FakePaymentProvider();
  provider.now = () => clock.now();
  const deps = { orders, payments, paymentProvider: provider, captcha, templates, clock };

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
      now: new Date(AGORA),
    }),
    ...orderOverrides,
  };
  orders.seed(order);

  const input = (overrides: Partial<CheckoutOrderInput> = {}): CheckoutOrderInput => ({
    token,
    email: EMAIL,
    captchaToken: 'captcha-de-teste',
    remoteIp: '203.0.113.9',
    ...overrides,
  });
  const run = (overrides: Partial<CheckoutOrderInput> = {}) =>
    checkoutOrder(input(overrides), deps);
  const stored = async () => (await orders.findById(order.id))!;

  return { orders, payments, captcha, clock, provider, order, run, stored };
}

describe('checkoutOrder: primeira cobrança', () => {
  it('cria a cobrança, grava o pagamento pending e devolve o Pix', async () => {
    const { run, payments, order, provider, clock } = await setup();

    const result = await run();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.status).toBe('awaiting_payment');
    expect(result.priceCents).toBe(990);
    expect(result.reused).toBe(false);
    const [payment] = payments.all();
    expect(payment).toMatchObject({
      orderId: order.id,
      provider: 'mercadopago',
      providerRef: 'ORDTEST1',
      method: 'pix',
      amountCents: 990,
      status: 'pending',
      paidAt: null,
      createdAt: clock.now(),
    });
    expect(result.pix).toEqual({
      copyPaste: payment.pixCopyPaste,
      qrPngBase64: payment.pixQrPngBase64,
      expiresAt: payment.pixExpiresAt,
    });
    expect(provider.calls).toHaveLength(1);
  });

  it('pede ao gateway o valor do pedido, chave <orderId>:0, e-mail e validade curta', async () => {
    const { run, provider, order } = await setup();

    await run();

    expect(provider.calls[0]).toEqual({
      orderId: order.id,
      amountCents: 990,
      description: 'DocGen - Recibo de pagamento',
      idempotencyKey: `${order.id}:0`,
      payerEmail: EMAIL,
      expiresInMinutes: PIX_EXPIRATION_MINUTES,
    });
  });

  it('description não leva nenhum dado do formulário', async () => {
    const { run, provider } = await setup();

    await run();

    const description = provider.calls[0].description;
    for (const value of Object.values(reciboFormData())) {
      expect(description).not.toContain(String(value));
    }
    expect(description).not.toContain(EMAIL);
  });

  it('validade do Pix é bem menor que a retenção de 48 h do pedido não pago', () => {
    expect(PIX_EXPIRATION_MINUTES * MINUTE_MS).toBeLessThanOrEqual(HOUR_MS);
    expect(PIX_EXPIRATION_MINUTES * MINUTE_MS).toBeLessThan(
      (UNPAID_RETENTION_HOURS * HOUR_MS) / 24,
    );
  });

  it('draft vai para awaiting_payment e o e-mail normalizado é gravado', async () => {
    const { run, stored } = await setup();

    await run({ email: '  Zzq.Ficticio@EXAMPLE.com ' });

    const order = await stored();
    expect(order.status).toBe('awaiting_payment');
    expect(order.email).toBe('Zzq.Ficticio@example.com');
  });

  it('aceita pedido já em awaiting_payment (Pix anterior falhou ou venceu)', async () => {
    const { run, stored } = await setup({ status: 'awaiting_payment' });

    const result = await run();

    expect(result.ok).toBe(true);
    expect((await stored()).status).toBe('awaiting_payment');
  });

  it('usa a versão gravada do template no nome da cobrança', async () => {
    const { run, provider } = await setup({
      templateId: 'contrato-de-aluguel',
      templateVersion: 1,
    });

    await run();

    expect(provider.calls[0].description).toBe(
      `DocGen - ${templates.get('contrato-de-aluguel', 1)?.meta.name}`,
    );
  });
});

describe('checkoutOrder: reaproveitamento', () => {
  it('chamada repetida devolve a mesma cobrança sem chamar o gateway', async () => {
    const { run, provider, payments } = await setup();

    const primeira = await run();
    const segunda = await run();

    expect(provider.calls).toHaveLength(1);
    expect(payments.all()).toHaveLength(1);
    expect(segunda.ok && segunda.reused).toBe(true);
    if (primeira.ok && segunda.ok) expect(segunda.pix).toEqual(primeira.pix);
  });

  it('reaproveita enquanto faltar mais que a folga mínima', async () => {
    const { run, provider, clock } = await setup();
    await run();

    clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS - PIX_REUSE_MIN_REMAINING_MS - 1);
    const result = await run();

    expect(result.ok && result.reused).toBe(true);
    expect(provider.calls).toHaveLength(1);
  });

  it('Pix vencendo (dentro da folga) ou vencido: cria outro com a chave seguinte', async () => {
    const { run, provider, payments, order, clock, stored } = await setup();
    await run();

    clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS - PIX_REUSE_MIN_REMAINING_MS);
    const result = await run();

    expect(result.ok && result.reused).toBe(false);
    expect(provider.calls.map((c) => c.idempotencyKey)).toEqual([`${order.id}:0`, `${order.id}:1`]);
    expect(payments.all()).toHaveLength(2);
    expect(payments.all().every((p) => p.status === 'pending')).toBe(true);
    // Status não muda: continua aguardando.
    expect((await stored()).status).toBe('awaiting_payment');
  });

  it('não reaproveita pagamento failed', async () => {
    const { run, provider, payments, order } = await setup({ status: 'awaiting_payment' });
    payments.seed({
      id: crypto.randomUUID(),
      orderId: order.id,
      provider: 'mercadopago',
      providerRef: 'ORDANTIGA',
      method: 'pix',
      amountCents: 990,
      status: 'failed',
      createdAt: new Date(AGORA),
      paidAt: null,
      pixCopyPaste: '000201antigo',
      pixQrPngBase64: null,
      pixExpiresAt: new Date(Date.parse(AGORA) + HOUR_MS),
    });

    const result = await run();

    expect(result.ok && result.reused).toBe(false);
    expect(provider.calls[0].idempotencyKey).toBe(`${order.id}:1`);
  });

  it('não reaproveita registro sem dados do Pix', async () => {
    const { run, provider, payments, order } = await setup({ status: 'awaiting_payment' });
    payments.seed({
      id: crypto.randomUUID(),
      orderId: order.id,
      provider: 'mercadopago',
      providerRef: 'ORDSEMPIX',
      method: 'pix',
      amountCents: 990,
      status: 'pending',
      createdAt: new Date(AGORA),
      paidAt: null,
      pixCopyPaste: null,
      pixQrPngBase64: null,
      pixExpiresAt: null,
    });

    const result = await run();

    expect(result.ok && result.reused).toBe(false);
    expect(provider.calls).toHaveLength(1);
  });

  it('pedido em draft com Pix pendente (processo caiu no meio) vai para awaiting_payment', async () => {
    const { run, payments, order, stored } = await setup();
    payments.seed({
      id: crypto.randomUUID(),
      orderId: order.id,
      provider: 'mercadopago',
      providerRef: 'ORDPENDENTE',
      method: 'pix',
      amountCents: 990,
      status: 'pending',
      createdAt: new Date(AGORA),
      paidAt: null,
      pixCopyPaste: '000201pendente',
      pixQrPngBase64: null,
      pixExpiresAt: new Date(Date.parse(AGORA) + 20 * MINUTE_MS),
    });

    const result = await run();

    expect(result.ok && result.reused).toBe(true);
    expect((await stored()).status).toBe('awaiting_payment');
  });

  it('reaproveitar grava o e-mail novo (a pessoa corrigiu o endereço)', async () => {
    const { run, stored } = await setup();
    await run();

    await run({ email: 'zzq.corrigido@example.com' });

    expect((await stored()).email).toBe('zzq.corrigido@example.com');
  });
});

describe('checkoutOrder: clique duplo (corrida)', () => {
  it('duas chamadas simultâneas geram uma cobrança só', async () => {
    const { run, payments, provider } = await setup();

    const [a, b] = await Promise.all([run(), run()]);

    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.pix).toEqual(b.pix);
    // As duas mandaram a mesma chave; o gateway devolveu a mesma cobrança; o UNIQUE barrou a 2ª.
    expect(new Set(provider.calls.map((c) => c.idempotencyKey)).size).toBe(1);
    expect(payments.all()).toHaveLength(1);
  });
});

describe('checkoutOrder: recusas', () => {
  it.each(['', 'sem-arroba', 'a'.repeat(250) + '@x.com', 42])(
    'e-mail inválido (%j) → invalid_email',
    async (email) => {
      const { run, captcha, provider, stored } = await setup();

      const result = await run({ email });

      expect(result).toEqual({ ok: false, error: 'invalid_email' });
      // Validação antes do captcha (token de uso único) e do gateway.
      expect(captcha.calls).toHaveLength(0);
      expect(provider.calls).toHaveLength(0);
      expect((await stored()).status).toBe('draft');
    },
  );

  it.each(['', 'curto', generateToken()])(
    'token ausente, mal formado ou de outro pedido → not_found',
    async (token) => {
      const { run, captcha, provider } = await setup();

      const result = await run({ token });

      expect(result).toEqual({ ok: false, error: 'not_found' });
      expect(captcha.calls).toHaveLength(0);
      expect(provider.calls).toHaveLength(0);
    },
  );

  it('pedido vencido (48 h sem pagamento) → not_found, sem captcha nem gateway', async () => {
    const { run, clock, captcha, provider } = await setup();
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);

    const result = await run();

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(captcha.calls).toHaveLength(0);
    expect(provider.calls).toHaveLength(0);
  });

  it('pedido já apagado (expired, sem formData) → not_found', async () => {
    const { run } = await setup({ status: 'expired', formData: null });

    expect(await run()).toEqual({ ok: false, error: 'not_found' });
  });

  it('pedido perto de vencer (o Pix viveria além da retenção) → not_found, sem gateway', async () => {
    const { run, clock, provider } = await setup();
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS - PIX_EXPIRATION_MINUTES * MINUTE_MS);

    const result = await run();

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(provider.calls).toHaveLength(0);
  });

  it.each(['paid', 'delivered'] as const)(
    'pedido %s → already_paid, sem captcha nem cobrança',
    async (status) => {
      const { run, order, captcha, provider, payments } = await setup({ status });

      const result = await run();

      expect(result).toEqual({ ok: false, error: 'already_paid', orderId: order.id });
      expect(captcha.calls).toHaveLength(0);
      expect(provider.calls).toHaveLength(0);
      expect(payments.all()).toHaveLength(0);
    },
  );

  it('captcha recusado → captcha_failed, sem gateway e sem mudar o pedido', async () => {
    const { run, order, captcha, provider, stored } = await setup();
    captcha.result = 'rejected';

    const result = await run();

    expect(result).toEqual({ ok: false, error: 'captcha_failed', orderId: order.id });
    expect(provider.calls).toHaveLength(0);
    const gravado = await stored();
    expect(gravado.status).toBe('draft');
    expect(gravado.email).toBeNull();
  });

  it('captcha indisponível → captcha_unavailable (falha fechada)', async () => {
    const { run, order, captcha, provider } = await setup();
    captcha.result = 'unavailable';

    expect(await run()).toEqual({ ok: false, error: 'captcha_unavailable', orderId: order.id });
    expect(provider.calls).toHaveLength(0);
  });

  it('confere o captcha com a ação checkout, o token e o IP', async () => {
    const { run, captcha } = await setup();

    await run();

    expect(captcha.calls).toEqual([
      { token: 'captcha-de-teste', remoteIp: '203.0.113.9', expectedAction: 'checkout' },
    ]);
  });

  it('captcha é conferido até no reaproveitamento (sem ele, nem o Pix existente sai)', async () => {
    const { run, order, captcha } = await setup();
    await run();
    captcha.result = 'rejected';

    expect(await run()).toEqual({ ok: false, error: 'captcha_failed', orderId: order.id });
  });
});

describe('checkoutOrder: falha do gateway', () => {
  it('PaymentProviderError → payment_provider_unavailable, sem pagamento nem e-mail gravados', async () => {
    const { run, provider, payments, order, stored } = await setup();
    const cause = new PaymentProviderError('http_error', 503);
    provider.failWith = cause;

    const result = await run();

    expect(result).toEqual({
      ok: false,
      error: 'payment_provider_unavailable',
      orderId: order.id,
      cause,
    });
    expect(payments.all()).toHaveLength(0);
    expect((await stored()).email).toBeNull();
  });

  it('a nova tentativa depois da falha usa a MESMA chave (o gateway pode ter criado a cobrança)', async () => {
    const { run, provider, order } = await setup();
    provider.failWith = new PaymentProviderError('timeout');
    await run();
    provider.failWith = null;

    await run();

    expect(provider.calls.map((c) => c.idempotencyKey)).toEqual([`${order.id}:0`, `${order.id}:0`]);
  });

  it('erro que não é do gateway (ex.: segredo ausente) sobe para virar 500', async () => {
    const { run, provider } = await setup();
    provider.failWith = new Error('MERCADOPAGO_ACCESS_TOKEN is not configured');

    await expect(run()).rejects.toThrow('MERCADOPAGO_ACCESS_TOKEN is not configured');
  });
});

describe('checkoutOrder: cobrança morta devolvida pela chave de idempotência', () => {
  it('timeout com o Pix criado + volta depois de vencer: grava a morta e devolve um Pix novo com :1', async () => {
    const { run, provider, payments, order, clock } = await setup();
    provider.loseNextResponse = true;
    const primeira = await run();
    expect(primeira.ok).toBe(false);

    clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS + MINUTE_MS);
    const result = await run();

    expect(provider.calls.map((c) => c.idempotencyKey)).toEqual([
      `${order.id}:0`,
      `${order.id}:0`,
      `${order.id}:1`,
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reused).toBe(false);
    expect(result.pix.expiresAt.getTime() - clock.now().getTime()).toBe(
      PIX_EXPIRATION_MINUTES * MINUTE_MS,
    );
    // A morta fica registrada (o n avança e o webhook a reconhece se alguém pagar).
    expect(payments.all().map((p) => p.providerRef)).toEqual(['ORDTEST1', 'ORDTEST2']);
  });

  it('Pix que chega com menos que a folga mínima também conta como morto', async () => {
    const { run, provider, clock } = await setup();
    provider.forceExpiresAt = new Date(clock.now().getTime() + PIX_REUSE_MIN_REMAINING_MS);

    const result = await run();

    expect(provider.calls).toHaveLength(2);
    expect(result).toMatchObject({ ok: false, error: 'payment_provider_unavailable' });
  });

  it('duas cobranças mortas seguidas → payment_provider_unavailable (expired_charge), sem e-mail gravado', async () => {
    const { run, provider, payments, clock, stored } = await setup();
    provider.forceExpiresAt = new Date(clock.now().getTime() - MINUTE_MS);

    const result = await run();

    expect(provider.calls).toHaveLength(2);
    expect(result.ok).toBe(false);
    if (result.ok || result.error !== 'payment_provider_unavailable') return;
    expect(result.cause.code).toBe('expired_charge');
    expect(payments.all()).toHaveLength(2);
    expect((await stored()).email).toBeNull();
  });
});

describe('checkoutOrder: nunca confirma pagamento', () => {
  it('nenhuma sequência de checkouts leva o pedido ou o pagamento a paid', async () => {
    const { run, clock, payments, stored } = await setup();

    for (let i = 0; i < 5; i++) {
      await run();
      clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS);
    }

    expect((await stored()).status).toBe('awaiting_payment');
    expect(payments.all().some((p) => p.status === 'paid' || p.paidAt !== null)).toBe(false);
  });
});

describe('checkoutOrder: valor da cobrança', () => {
  it.each([1, 99, 990, 1990, 100_000, Number.MAX_SAFE_INTEGER])(
    'pedido de %i centavos: gateway, pagamento e resposta usam o price_cents do pedido',
    async (priceCents) => {
      const { run, provider, payments } = await setup({ priceCents });

      const result = await run();

      expect(provider.calls[0].amountCents).toBe(priceCents);
      expect(payments.all()[0].amountCents).toBe(priceCents);
      expect(result.ok && result.priceCents).toBe(priceCents);
    },
  );

  it('campos extras na entrada (amountCents, priceCents) não mudam o valor cobrado', async () => {
    const { run, provider } = await setup({ priceCents: 990 });
    const forjado = { amountCents: 1, priceCents: 1 } as Partial<CheckoutOrderInput>;

    await run(forjado);

    expect(provider.calls[0].amountCents).toBe(990);
  });

  it('a cobrança reaproveitada devolve o valor atual do pedido e do pagamento gravado', async () => {
    const { run } = await setup({ priceCents: 1990 });
    await run();

    const segunda = await run();

    expect(segunda.ok && segunda.priceCents).toBe(1990);
  });
});

describe('checkoutOrder: o que vai para o gateway', () => {
  it('o hash do token do pedido não vai para o gateway', async () => {
    const { run, provider, order } = await setup();

    await run();

    expect(JSON.stringify(provider.calls)).not.toContain(order.tokenHash);
  });

  it('o token em texto puro não aparece em nenhum campo enviado ao gateway', async () => {
    const token = generateToken();
    const { provider, ...ctx } = await setup({ tokenHash: await hashToken(token) });

    await ctx.run({ token });

    expect(provider.calls).toHaveLength(1);
    expect(JSON.stringify(provider.calls)).not.toContain(token);
  });

  it.each(['recibo', 'contrato-de-aluguel', 'declaracao-de-residencia', 'prestacao-de-servicos'])(
    'description do %s é só "DocGen - <nome do documento>", sem e-mail nem dado do formulário',
    async (templateId) => {
      const { run, provider } = await setup({ templateId, templateVersion: 1 });

      await run();

      const description = provider.calls[0].description;
      expect(description).toBe(`DocGen - ${templates.get(templateId, 1)?.meta.name}`);
      expect(description).not.toContain('@');
      for (const valor of Object.values(reciboFormData())) {
        expect(description).not.toContain(String(valor));
      }
    },
  );

  it('template/versão que não existe mais no catálogo: description genérica "DocGen - Documento"', async () => {
    const { run, provider } = await setup({ templateVersion: 999 });

    await run();

    expect(provider.calls[0].description).toBe('DocGen - Documento');
  });

  it('e-mail enviado ao gateway é o normalizado (sem espaços, domínio minúsculo)', async () => {
    const { run, provider } = await setup();

    await run({ email: '  Zzq@EXAMPLE.com\t' });

    expect(provider.calls[0].payerEmail).toBe('Zzq@example.com');
  });
});

describe('checkoutOrder: retenção (pedido não pago some em 48 h)', () => {
  // Pix novo só se o pedido vive por toda a validade do Pix + 5 min de folga.
  const LIMITE_MS =
    UNPAID_RETENTION_HOURS * HOUR_MS - PIX_EXPIRATION_MINUTES * MINUTE_MS - 5 * MINUTE_MS;

  it('1 ms antes do limite (48 h - 35 min): ainda cria o Pix', async () => {
    const { run, clock, provider } = await setup();
    clock.advance(LIMITE_MS - 1);

    const result = await run();

    expect(result.ok).toBe(true);
    expect(provider.calls).toHaveLength(1);
  });

  it('exatamente no limite (48 h - 35 min): recusa com not_found, sem gateway', async () => {
    const { run, clock, provider, stored } = await setup();
    clock.advance(LIMITE_MS);

    const result = await run();

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(provider.calls).toHaveLength(0);
    // Nem muda o status: o pedido continua draft para a limpeza.
    expect((await stored()).status).toBe('draft');
  });

  it('o Pix criado no último instante permitido vence antes de a limpeza apagar o pedido', async () => {
    const { run, clock, order } = await setup();
    clock.advance(LIMITE_MS - 1);

    const result = await run();

    if (!result.ok) throw new Error('esperava sucesso');
    const apagamento = order.createdAt.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS;
    expect(apagamento - result.pix.expiresAt.getTime()).toBeGreaterThanOrEqual(5 * MINUTE_MS);
  });

  it('depois do limite, um Pix pendente ainda válido é reaproveitado (ele já vence antes da limpeza)', async () => {
    const { run, clock, provider } = await setup();
    clock.advance(LIMITE_MS - 1);
    await run();

    clock.advance(10 * MINUTE_MS);
    const result = await run();

    expect(result.ok && result.reused).toBe(true);
    expect(provider.calls).toHaveLength(1);
  });

  it('depois do limite, Pix pendente vencido NÃO gera outro', async () => {
    const { run, clock, provider } = await setup();
    clock.advance(LIMITE_MS - 1);
    await run();

    clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS);
    const result = await run();

    expect(result).toEqual({ ok: false, error: 'not_found' });
    expect(provider.calls).toHaveLength(1);
  });

  it('1 ms antes das 48 h ainda é o mesmo not_found (janela do Pix), e às 48 h também', async () => {
    for (const ms of [UNPAID_RETENTION_HOURS * HOUR_MS - 1, UNPAID_RETENTION_HOURS * HOUR_MS]) {
      const { run, clock } = await setup();
      clock.advance(ms);

      expect(await run()).toEqual({ ok: false, error: 'not_found' });
    }
  });

  it('pedido em awaiting_payment vencido (a limpeza ainda não passou) → not_found sem captcha', async () => {
    const { run, clock, captcha } = await setup({ status: 'awaiting_payment' });
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS + 1);

    expect(await run()).toEqual({ ok: false, error: 'not_found' });
    expect(captcha.calls).toHaveLength(0);
  });

  it('pedido com formData apagado mas status ainda draft → not_found', async () => {
    const { run, provider } = await setup({ formData: null });

    expect(await run()).toEqual({ ok: false, error: 'not_found' });
    expect(provider.calls).toHaveLength(0);
  });
});

describe('checkoutOrder: falha do gateway e nova tentativa', () => {
  it('falhou: pedido fica awaiting_payment, sem pagamento; a próxima tentativa cria o Pix', async () => {
    const { run, provider, payments, stored } = await setup();
    provider.failWith = new PaymentProviderError('http_error', 500);

    await run();
    expect((await stored()).status).toBe('awaiting_payment');
    expect(payments.all()).toHaveLength(0);

    provider.failWith = null;
    const result = await run();

    expect(result.ok && result.reused).toBe(false);
    expect(payments.all()).toHaveLength(1);
    expect((await stored()).email).toBe(EMAIL);
    expect((await stored()).status).toBe('awaiting_payment');
  });

  it.each(['timeout', 'network', 'invalid_response'] as const)(
    'falha %s vira payment_provider_unavailable com o código preservado',
    async (code) => {
      const { run, provider } = await setup();
      provider.failWith = new PaymentProviderError(code);

      const result = await run();

      expect(result.ok === false && result.error).toBe('payment_provider_unavailable');
      if (!result.ok && result.error === 'payment_provider_unavailable') {
        expect(result.cause.code).toBe(code);
      }
    },
  );
});

describe('checkoutOrder: vários Pix vencidos', () => {
  it('cada Pix vencido gera a chave seguinte (:0, :1, :2), sem mudar status nem valor', async () => {
    const { run, clock, provider, payments, order, stored } = await setup();

    for (let i = 0; i < 3; i++) {
      await run();
      clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS);
    }

    expect(provider.calls.map((c) => c.idempotencyKey)).toEqual([
      `${order.id}:0`,
      `${order.id}:1`,
      `${order.id}:2`,
    ]);
    expect(new Set(payments.all().map((p) => p.providerRef)).size).toBe(3);
    expect(payments.all().every((p) => p.amountCents === order.priceCents)).toBe(true);
    expect((await stored()).status).toBe('awaiting_payment');
  });

  it('entre vários pendentes, reaproveita o mais novo que ainda vale', async () => {
    const { run, clock } = await setup();
    await run();
    clock.advance(PIX_EXPIRATION_MINUTES * MINUTE_MS);
    const segunda = await run();

    clock.advance(5 * MINUTE_MS);
    const terceira = await run();

    expect(terceira.ok && terceira.reused).toBe(true);
    if (segunda.ok && terceira.ok) expect(terceira.pix).toEqual(segunda.pix);
  });
});

describe('checkoutOrder: corrida', () => {
  it('cinco cliques simultâneos geram uma cobrança só, e todos veem o mesmo Pix', async () => {
    const { run, payments } = await setup();

    const resultados = await Promise.all(Array.from({ length: 5 }, () => run()));

    expect(payments.all()).toHaveLength(1);
    const pix = resultados.map((r) => (r.ok ? r.pix.copyPaste : null));
    expect(new Set(pix).size).toBe(1);
    expect(pix[0]).not.toBeNull();
  });

  it('cobrança devolvida pelo gateway já gravada para OUTRO pedido: erro, e o Pix alheio não sai', async () => {
    const { run, payments, stored } = await setup();
    // O gateway falso devolve ORDTEST1 na primeira chamada; outro pedido já tem essa cobrança.
    payments.seed({
      id: crypto.randomUUID(),
      orderId: 'outro-pedido',
      provider: 'mercadopago',
      providerRef: 'ORDTEST1',
      method: 'pix',
      amountCents: 990,
      status: 'pending',
      createdAt: new Date(AGORA),
      paidAt: null,
      pixCopyPaste: '000201dooutro',
      pixQrPngBase64: null,
      pixExpiresAt: new Date(Date.parse(AGORA) + 20 * MINUTE_MS),
    });

    await expect(run()).rejects.toThrow('does not belong');
    expect((await stored()).email).toBeNull();
  });
});

describe('checkoutOrder: nunca confirma pagamento (propriedade)', () => {
  it('em qualquer combinação de status inicial do pagamento e resultado do gateway, nada vira paid', async () => {
    const statusIniciais = ['draft', 'awaiting_payment'] as const;
    const falhas = [null, new PaymentProviderError('timeout')];
    for (const status of statusIniciais) {
      for (const falha of falhas) {
        const { run, provider, payments, stored } = await setup({ status });
        provider.failWith = falha;

        const result = await run();

        expect(result.ok ? result.status : 'erro').not.toBe('paid');
        expect((await stored()).status).not.toBe('paid');
        expect(payments.all().every((p) => p.status === 'pending' && p.paidAt === null)).toBe(true);
      }
    }
  });

  it('não chama getCharge nem confirmPayment (só o webhook confirma)', async () => {
    const { run, provider, payments } = await setup();
    let consultou = false;
    provider.getCharge = async () => {
      consultou = true;
      throw new Error('não deveria');
    };
    payments.confirmPayment = async () => {
      throw new Error('checkout não confirma pagamento');
    };

    const result = await run();

    expect(result.ok).toBe(true);
    expect(consultou).toBe(false);
  });
});
