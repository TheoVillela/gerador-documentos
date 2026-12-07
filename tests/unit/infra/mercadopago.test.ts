import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaymentProviderError, type PaymentProvider } from '../../../src/domain/payments/provider';
import { parseEnvironment, type AppEnvironment } from '../../../src/infra/environment';
import {
  centsToDecimal,
  decimalToCents,
  mapStatus,
  MercadoPagoProvider,
} from '../../../src/infra/payments/mercadopago';

// Dados fictícios: token de teste inventado, e-mail em example.com.
const ACCESS_TOKEN = 'TEST-0000000000000000-000000-zzqficticio';
const EMAIL = 'zzq.ficticio@example.com';
const AGORA = new Date('2026-12-04T15:00:00.000Z');
const ORDER_ID = 'ORD01JFICTICIO000000000000';
const BR_CODE =
  '00020126580014br.gov.bcb.pix0136ficticio-0000-0000-0000-0000000000005204000053039865802BR6304ABCD';
const QR_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

type FetchArgs = Parameters<typeof fetch>;

function fakeFetch(respond: () => Response | Promise<Response>) {
  return vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => respond());
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Resposta de criação no formato da documentação da Orders API. */
function orderCreated(
  overrides: Record<string, unknown> = {},
  payment: Record<string, unknown> = {},
) {
  return {
    id: ORDER_ID,
    type: 'online',
    processing_mode: 'automatic',
    external_reference: 'pedido-1',
    total_amount: '9.90',
    status: 'action_required',
    status_detail: 'waiting_transfer',
    transactions: {
      payments: [
        {
          id: 'PAY01JFICTICIO',
          amount: '9.90',
          status: 'action_required',
          status_detail: 'waiting_transfer',
          payment_method: {
            id: 'pix',
            type: 'bank_transfer',
            ticket_url: 'https://www.mercadopago.com.br/sandbox/payments/ficticio/ticket',
            qr_code: BR_CODE,
            qr_code_base64: QR_BASE64,
          },
          ...payment,
        },
      ],
    },
    ...overrides,
  };
}

function provider(
  fetchImpl: typeof fetch,
  extra: { timeoutMs?: number; accessToken?: string } = {},
) {
  return new MercadoPagoProvider({
    environment: 'development',
    accessToken: extra.accessToken ?? ACCESS_TOKEN,
    fetch: fetchImpl,
    timeoutMs: extra.timeoutMs,
    now: () => AGORA,
  });
}

const input = {
  orderId: 'pedido-1',
  amountCents: 990,
  description: 'DocGen - Recibo de pagamento',
  idempotencyKey: 'pedido-1:0',
  payerEmail: EMAIL,
  expiresInMinutes: 30,
};

async function providerError(promise: Promise<unknown>): Promise<PaymentProviderError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(PaymentProviderError);
  return err as PaymentProviderError;
}

// Spies de console (e outros) nunca vazam de um teste para o outro.
afterEach(() => {
  vi.restoreAllMocks();
});

describe('MercadoPagoProvider.createPixCharge: requisição', () => {
  it('faz POST em /v1/orders com o corpo da Orders API', async () => {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));

    await provider(fetchSpy).createPixCharge(input);

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.mercadopago.com/v1/orders');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      type: 'online',
      processing_mode: 'automatic',
      external_reference: 'pedido-1',
      description: 'DocGen - Recibo de pagamento',
      total_amount: '9.90',
      payer: { email: EMAIL },
      transactions: {
        payments: [
          {
            amount: '9.90',
            payment_method: { id: 'pix', type: 'bank_transfer' },
            expiration_time: 'PT30M',
          },
        ],
      },
    });
  });

  it('manda Bearer, X-Idempotency-Key, JSON e um AbortSignal (timeout)', async () => {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));

    await provider(fetchSpy).createPixCharge(input);

    const init = fetchSpy.mock.calls[0][1];
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(headers.get('x-idempotency-key')).toBe('pedido-1:0');
    expect(headers.get('content-type')).toBe('application/json');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('a validade pedida vem de expiresInMinutes', async () => {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));

    await provider(fetchSpy).createPixCharge({ ...input, expiresInMinutes: 45 });

    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.transactions.payments[0].expiration_time).toBe('PT45M');
  });

  it('sem Access Token lança erro de configuração (não PaymentProviderError) sem chamar a rede', async () => {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));

    const err = await provider(fetchSpy, { accessToken: '' })
      .createPixCharge(input)
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PaymentProviderError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('construir sem Access Token não lança (não derruba as outras rotas)', () => {
    expect(
      () => new MercadoPagoProvider({ environment: 'development', accessToken: '' }),
    ).not.toThrow();
  });
});

describe('MercadoPagoProvider.createPixCharge: resposta', () => {
  it('devolve id da order, copia e cola, QR e vencimento = pedido + validade', async () => {
    const charge = await provider(fakeFetch(() => json(orderCreated(), 201))).createPixCharge(
      input,
    );

    expect(charge).toEqual({
      providerRef: ORDER_ID,
      pixCopyPaste: BR_CODE,
      qrCodePngBase64: QR_BASE64,
      expiresAt: new Date(AGORA.getTime() + 30 * 60 * 1000),
    });
  });

  it('usa date_of_expiration do gateway quando vem antes do que pedimos', async () => {
    const antes = '2026-12-04T15:20:00.000Z';
    const charge = await provider(
      fakeFetch(() => json(orderCreated({}, { date_of_expiration: antes }), 201)),
    ).createPixCharge(input);

    expect(charge.expiresAt.toISOString()).toBe(antes);
  });

  it('date_of_expiration depois do que pedimos (+ tolerância) → invalid_response (Pix sobreviveria ao pedido)', async () => {
    const err = await providerError(
      provider(
        fakeFetch(() =>
          json(orderCreated({}, { date_of_expiration: '2026-12-05T15:00:00Z' }), 201),
        ),
      ).createPixCharge(input),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('date_of_expiration dentro da tolerância de relógio (1 min) é aceita', async () => {
    const limite = new Date(AGORA.getTime() + 31 * 60 * 1000).toISOString();
    const charge = await provider(
      fakeFetch(() => json(orderCreated({}, { date_of_expiration: limite }), 201)),
    ).createPixCharge(input);

    expect(charge.expiresAt.toISOString()).toBe(limite);
  });

  it('date_of_expiration 1 ms além da tolerância → invalid_response', async () => {
    const alem = new Date(AGORA.getTime() + 31 * 60 * 1000 + 1).toISOString();
    const err = await providerError(
      provider(
        fakeFetch(() => json(orderCreated({}, { date_of_expiration: alem }), 201)),
      ).createPixCharge(input),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('sem date_of_expiration: conta a validade do created_date da order (order antiga devolvida pela chave)', async () => {
    const criadaHa40Min = new Date(AGORA.getTime() - 40 * 60 * 1000).toISOString();
    const charge = await provider(
      fakeFetch(() => json(orderCreated({ created_date: criadaHa40Min }), 201)),
    ).createPixCharge(input);

    expect(charge.expiresAt).toEqual(new Date(AGORA.getTime() - 10 * 60 * 1000));
  });

  it('created_date no futuro (relógio adiantado) não estende a validade além de agora + validade', async () => {
    const charge = await provider(
      fakeFetch(() => json(orderCreated({ created_date: '2026-12-04T16:00:00Z' }), 201)),
    ).createPixCharge(input);

    expect(charge.expiresAt).toEqual(new Date(AGORA.getTime() + 30 * 60 * 1000));
  });

  it('created_date ilegível cai em agora + validade', async () => {
    const charge = await provider(
      fakeFetch(() => json(orderCreated({ created_date: 'ontem' }), 201)),
    ).createPixCharge(input);

    expect(charge.expiresAt).toEqual(new Date(AGORA.getTime() + 30 * 60 * 1000));
  });

  it('QR ausente ou que não é base64 vira null (a tela mostra só o copia e cola)', async () => {
    for (const qr of [undefined, '', 'javascript:alert(1)', '"><img src=x>', 'a'.repeat(100_001)]) {
      const charge = await provider(
        fakeFetch(() =>
          json(
            orderCreated(
              {},
              {
                payment_method: {
                  id: 'pix',
                  type: 'bank_transfer',
                  qr_code: BR_CODE,
                  qr_code_base64: qr,
                },
              },
            ),
            201,
          ),
        ),
      ).createPixCharge(input);
      expect(charge.qrCodePngBase64).toBeNull();
    }
  });

  it.each([
    ['sem id', orderCreated({ id: undefined })],
    ['id com caracteres estranhos', orderCreated({ id: '../v1/payments' })],
    ['sem transactions', orderCreated({ transactions: undefined })],
    ['payments vazio', orderCreated({ transactions: { payments: [] } })],
    ['sem qr_code', orderCreated({}, { payment_method: { id: 'pix', type: 'bank_transfer' } })],
    [
      'qr_code com quebra de linha',
      orderCreated({}, { payment_method: { id: 'pix', qr_code: 'abc\ndef' } }),
    ],
    [
      'qr_code gigante',
      orderCreated({}, { payment_method: { id: 'pix', qr_code: 'a'.repeat(1025) } }),
    ],
    ['corpo que é lista', []],
    ['corpo null', null],
  ])('resposta malformada (%s) → invalid_response', async (_caso, body) => {
    const err = await providerError(
      provider(fakeFetch(() => json(body, 201))).createPixCharge(input),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('corpo que não é JSON → invalid_response', async () => {
    const err = await providerError(
      provider(fakeFetch(() => new Response('<html>', { status: 200 }))).createPixCharge(input),
    );
    expect(err.code).toBe('invalid_response');
  });
});

describe('MercadoPagoProvider: falhas do gateway', () => {
  it.each([400, 401, 409, 429, 500, 503])('HTTP %i → http_error com o status', async (status) => {
    const err = await providerError(
      provider(fakeFetch(() => json({ message: `erro com ${EMAIL}` }, status))).createPixCharge(
        input,
      ),
    );
    expect(err.code).toBe('http_error');
    expect(err.httpStatus).toBe(status);
    // O corpo do gateway (que pode repetir o e-mail) não entra na mensagem do erro.
    expect(err.message).not.toContain(EMAIL);
  });

  it('erro de rede → network, sem a mensagem original', async () => {
    const fetchSpy = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError(`falha ${ACCESS_TOKEN}`)),
    );

    const err = await providerError(provider(fetchSpy).createPixCharge(input));

    expect(err.code).toBe('network');
    expect(err.message).not.toContain(ACCESS_TOKEN);
  });

  it('resposta que nunca chega → timeout', async () => {
    const fetchPendurado = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const inicio = Date.now();

    const err = await providerError(
      provider(fetchPendurado, { timeoutMs: 20 }).createPixCharge(input),
    );

    expect(err.code).toBe('timeout');
    expect(Date.now() - inicio).toBeLessThan(2000);
  });
});

describe('MercadoPagoProvider.getCharge', () => {
  function orderStatus(order: Record<string, unknown>, payment: Record<string, unknown> = {}) {
    return orderCreated(order, payment);
  }

  it('faz GET em /v1/orders/{id} com Bearer e sem X-Idempotency-Key', async () => {
    const fetchSpy = fakeFetch(() => json(orderStatus({})));

    await provider(fetchSpy).getCharge(ORDER_ID);

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(`https://api.mercadopago.com/v1/orders/${ORDER_ID}`);
    expect(init?.method).toBe('GET');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(headers.has('x-idempotency-key')).toBe(false);
  });

  it('aguardando transferência → pending, sem paidAt', async () => {
    const charge = await provider(fakeFetch(() => json(orderStatus({})))).getCharge(ORDER_ID);

    expect(charge).toEqual({
      providerRef: ORDER_ID,
      status: 'pending',
      amountCents: 990,
      paidAt: null,
    });
  });

  it('order processed → paid, com a data de aprovação', async () => {
    const charge = await provider(
      fakeFetch(() =>
        json(
          orderStatus(
            { status: 'processed', status_detail: 'accredited' },
            { status: 'processed', date_approved: '2026-12-04T15:05:00.000Z' },
          ),
        ),
      ),
    ).getCharge(ORDER_ID);

    expect(charge.status).toBe('paid');
    expect(charge.paidAt?.toISOString()).toBe('2026-12-04T15:05:00.000Z');
  });

  it('prefere paid_amount ao amount', async () => {
    const charge = await provider(
      fakeFetch(() =>
        json(orderStatus({ status: 'processed' }, { status: 'processed', paid_amount: '9.89' })),
      ),
    ).getCharge(ORDER_ID);

    expect(charge.amountCents).toBe(989);
  });

  it('total_amount diferente do amount do pagamento → invalid_response', async () => {
    const err = await providerError(
      provider(fakeFetch(() => json(orderStatus({ total_amount: '19.90' })))).getCharge(ORDER_ID),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('paid_amount ilegível → invalid_response (não cai calado no amount)', async () => {
    const err = await providerError(
      provider(fakeFetch(() => json(orderStatus({}, { paid_amount: 'nove' })))).getCharge(ORDER_ID),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('resposta de outra order → invalid_response', async () => {
    const err = await providerError(
      provider(fakeFetch(() => json(orderStatus({ id: 'ORDOUTRA' })))).getCharge(ORDER_ID),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('id fora do formato não vai para a URL', async () => {
    const fetchSpy = fakeFetch(() => json(orderStatus({})));

    const err = await providerError(provider(fetchSpy).getCharge('../v1/payments?x=1'));

    expect(err.code).toBe('invalid_response');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('HTTP 404 → http_error', async () => {
    const err = await providerError(provider(fakeFetch(() => json({}, 404))).getCharge(ORDER_ID));
    expect(err.code).toBe('http_error');
    expect(err.httpStatus).toBe(404);
  });
});

describe('mapStatus (conservador)', () => {
  it.each([
    ['processed', undefined, 'paid'],
    [undefined, 'processed', 'paid'],
    [undefined, 'approved', 'paid'],
    ['action_required', 'action_required', 'pending'],
    ['created', undefined, 'pending'],
    ['status_novo_desconhecido', 'outro', 'pending'],
    [undefined, undefined, 'pending'],
    ['cancelled', undefined, 'failed'],
    ['expired', 'expired', 'failed'],
    ['failed', undefined, 'failed'],
    [undefined, 'rejected', 'failed'],
    ['refunded', 'processed', 'refunded'],
    [undefined, 'refunded', 'refunded'],
    // Order cancelada com pagamento "aprovado": desconfia, não libera.
    ['cancelled', 'approved', 'failed'],
  ] as const)('order=%s pagamento=%s → %s', (order, payment, esperado) => {
    expect(mapStatus(order, payment)).toBe(esperado);
  });
});

describe('verifyWebhook sem segredo', () => {
  it('recusa tudo (falha fechada); a assinatura é testada em mercadopago-webhook.test.ts', async () => {
    const port: PaymentProvider = provider(fakeFetch(() => json({})));
    const result = await port.verifyWebhook({
      url: 'https://docgen.test/api/webhooks/mercadopago?data.id=ORD1',
      headers: { 'x-signature': 'ts=1,v1=abc' },
      rawBody: '{}',
    });
    expect(result).toEqual({ ok: false, reason: 'secret_missing' });
  });
});

describe('conversão de valores', () => {
  it.each([
    [990, '9.90'],
    [1, '0.01'],
    [100, '1.00'],
    [1990, '19.90'],
    [123456, '1234.56'],
  ])('centsToDecimal(%i) = %s', (cents, texto) => {
    expect(centsToDecimal(cents)).toBe(texto);
  });

  it.each([0, -1, 9.5, Number.NaN])('centsToDecimal recusa %s', (cents) => {
    expect(() => centsToDecimal(cents)).toThrow(RangeError);
  });

  it.each([
    ['9.90', 990],
    ['9.9', 990],
    ['10', 1000],
    [9.9, 990],
    [19.9, 1990],
    ['0.01', 1],
  ] as const)('decimalToCents(%s) = %i', (valor, cents) => {
    expect(decimalToCents(valor)).toBe(cents);
  });

  it.each(['9.999', '-1', 'abc', '', '1e3', null, undefined, {}, 0.1 + 0.2, Number.NaN])(
    'decimalToCents(%s) = null',
    (valor) => {
      expect(decimalToCents(valor)).toBeNull();
    },
  );
});

describe('MercadoPagoProvider: fetch global', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('chama o fetch global sem "this" da instância (no workerd isso lança Illegal invocation)', async () => {
    const strictFetch = vi.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(json(orderCreated(), 201));
    });
    vi.stubGlobal('fetch', strictFetch);

    const charge = await new MercadoPagoProvider({
      environment: 'development',
      accessToken: ACCESS_TOKEN,
    }).createPixCharge(input);

    expect(charge.providerRef).toBe(ORDER_ID);
    expect(strictFetch).toHaveBeenCalledOnce();
  });
});

describe('MercadoPagoProvider.createPixCharge: respostas fora do esperado', () => {
  const comMetodo = (method: Record<string, unknown>) =>
    orderCreated({}, { payment_method: { id: 'pix', type: 'bank_transfer', ...method } });

  it.each([
    ['id numérico', orderCreated({ id: 12345 })],
    ['id vazio', orderCreated({ id: '' })],
    ['id com 65 caracteres', orderCreated({ id: 'A'.repeat(65) })],
    ['qr_code numérico', comMetodo({ qr_code: 123 })],
    ['qr_code objeto', comMetodo({ qr_code: { valor: BR_CODE } })],
    ['qr_code vazio', comMetodo({ qr_code: '' })],
    ['qr_code com acento', comMetodo({ qr_code: `${BR_CODE}ç` })],
    ['qr_code com emoji', comMetodo({ qr_code: `${BR_CODE}\u{1F600}` })],
    ['qr_code com espaço sem quebra (NBSP)', comMetodo({ qr_code: `${BR_CODE}\u00A0` })],
    ['qr_code com caractere de controle', comMetodo({ qr_code: `${BR_CODE}\u0000` })],
    ['qr_code com tab', comMetodo({ qr_code: `${BR_CODE}\t` })],
    ['qr_code com DEL (0x7F)', comMetodo({ qr_code: `${BR_CODE}\x7F` })],
    ['qr_code de 1 MB', comMetodo({ qr_code: '0'.repeat(1024 * 1024) })],
    ['payment_method ausente', orderCreated({}, { payment_method: undefined })],
    ['payments não é lista', orderCreated({ transactions: { payments: { 0: {} } } })],
    ['primeiro pagamento null', orderCreated({ transactions: { payments: [null] } })],
    ['corpo é texto JSON', 'ok'],
    ['corpo é número', 42],
  ])('%s → invalid_response', async (_caso, body) => {
    const err = await providerError(
      provider(fakeFetch(() => json(body, 201))).createPixCharge(input),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('qr_code com exatamente 1024 caracteres ASCII visíveis é aceito (limite)', async () => {
    const code = 'A'.repeat(1024);

    const charge = await provider(
      fakeFetch(() => json(comMetodo({ qr_code: code, qr_code_base64: QR_BASE64 }), 201)),
    ).createPixCharge(input);

    expect(charge.pixCopyPaste).toBe(code);
  });

  it('qr_code_base64 com exatamente 100.000 caracteres é aceito (limite)', async () => {
    const qr = 'A'.repeat(100_000);

    const charge = await provider(
      fakeFetch(() => json(comMetodo({ qr_code: BR_CODE, qr_code_base64: qr }), 201)),
    ).createPixCharge(input);

    expect(charge.qrCodePngBase64).toBe(qr);
  });

  it.each([
    ['número', 12345],
    ['com quebra de linha', 'iVBORw0K\nGgo='],
    ['com acento', 'iVBORw0Kção='],
    ['com padding no meio', 'iVBO=Rw0K'],
  ])('qr_code_base64 %s vira null', async (_caso, qr) => {
    const charge = await provider(
      fakeFetch(() => json(comMetodo({ qr_code: BR_CODE, qr_code_base64: qr }), 201)),
    ).createPixCharge(input);

    expect(charge.qrCodePngBase64).toBeNull();
  });

  it('date_of_expiration inválida ou de outro tipo cai no vencimento pedido', async () => {
    for (const date of ['amanhã', 12345, null, '']) {
      const charge = await provider(
        fakeFetch(() => json(orderCreated({}, { date_of_expiration: date }), 201)),
      ).createPixCharge(input);

      expect(charge.expiresAt).toEqual(new Date(AGORA.getTime() + 30 * 60 * 1000));
    }
  });

  it.each([
    ['total_amount', { total_amount: '19.90' }, {}],
    ['amount do pagamento', {}, { amount: '0.01' }],
    ['total_amount numérico', { total_amount: 99.9 }, {}],
  ])(
    '%s diferente do valor pedido → invalid_response (o Pix cobraria outro valor)',
    async (_caso, order, payment) => {
      const err = await providerError(
        provider(fakeFetch(() => json(orderCreated(order, payment), 201))).createPixCharge(input),
      );
      expect(err.code).toBe('invalid_response');
    },
  );

  it('total_amount ilegível → invalid_response', async () => {
    const err = await providerError(
      provider(fakeFetch(() => json(orderCreated({ total_amount: 'nove' }), 201))).createPixCharge(
        input,
      ),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('valor igual escrito de outro jeito ("9.9", 9.9) é aceito', async () => {
    const charge = await provider(
      fakeFetch(() => json(orderCreated({ total_amount: 9.9 }, { amount: '9.9' }), 201)),
    ).createPixCharge(input);

    expect(charge.providerRef).toBe(ORDER_ID);
  });

  it('resposta sem total_amount nem amount é aceita (campos opcionais)', async () => {
    const charge = await provider(
      fakeFetch(() => json(orderCreated({ total_amount: undefined }, { amount: undefined }), 201)),
    ).createPixCharge(input);

    expect(charge.providerRef).toBe(ORDER_ID);
  });
});

describe('MercadoPagoProvider: valor enviado ao gateway', () => {
  it.each([
    [1, '0.01'],
    [99, '0.99'],
    [990, '9.90'],
    [1990, '19.90'],
    [100000, '1000.00'],
    [101, '1.01'],
    [109, '1.09'],
  ])('%i centavos → total_amount e amount "%s"', async (cents, texto) => {
    const fetchSpy = fakeFetch(() =>
      json(orderCreated({ total_amount: texto }, { amount: texto }), 201),
    );

    await provider(fetchSpy).createPixCharge({ ...input, amountCents: cents });

    const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
    expect(body.total_amount).toBe(texto);
    expect(body.transactions.payments[0].amount).toBe(texto);
  });

  it('centsToDecimal: ida e volta exata para todo valor de 1 centavo a R$ 2.000,00', () => {
    for (let cents = 1; cents <= 200_000; cents++) {
      const texto = centsToDecimal(cents);
      if (!/^\d+\.\d{2}$/.test(texto) || decimalToCents(texto) !== cents) {
        throw new Error(`falhou em ${cents}: ${texto}`);
      }
    }
  });

  it('centsToDecimal não sofre com ponto flutuante onde cents/100 sofre', () => {
    // 0.1 + 0.2 e afins: 29/100 * 100 = 28.999999999999996 em ponto flutuante.
    expect((29 / 100) * 100).not.toBe(29);
    expect(centsToDecimal(29)).toBe('0.29');
    expect(centsToDecimal(57)).toBe('0.57');
    expect(centsToDecimal(1_000_000_01)).toBe('1000000.01');
  });

  it('centsToDecimal no maior inteiro seguro não perde dígitos', () => {
    expect(centsToDecimal(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91');
  });

  it.each([Number.MAX_SAFE_INTEGER + 1, Number.POSITIVE_INFINITY, -990, 0.5])(
    'centsToDecimal recusa %s',
    (cents) => {
      expect(() => centsToDecimal(cents)).toThrow(RangeError);
    },
  );

  it('valor inválido não chega à rede', async () => {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));

    await expect(
      provider(fetchSpy).createPixCharge({ ...input, amountCents: 9.9 }),
    ).rejects.toThrow(RangeError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('decimalToCents: número em reais vira centavos certos para todo valor até R$ 2.000,00', () => {
    for (let cents = 0; cents <= 200_000; cents++) {
      if (decimalToCents(cents / 100) !== cents) throw new Error(`falhou em ${cents}`);
    }
  });
});

describe('MercadoPagoProvider.getCharge: respostas fora do esperado', () => {
  it.each([
    ['status numérico', { status: 1 }, { status: 2 }],
    ['status desconhecido', { status: 'em_analise_nova' }, { status: 'novo' }],
    ['status ausente', { status: undefined }, { status: undefined }],
  ])('%s → pending (nunca paid por engano)', async (_caso, order, payment) => {
    const charge = await provider(fakeFetch(() => json(orderCreated(order, payment)))).getCharge(
      ORDER_ID,
    );

    expect(charge.status).toBe('pending');
    expect(charge.paidAt).toBeNull();
  });

  it.each([
    ['amount ausente', {}, { amount: undefined }],
    ['amount com 3 casas', {}, { amount: '9.901' }],
    ['amount negativo', {}, { amount: '-9.90' }],
    ['amount objeto', {}, { amount: { valor: '9.90' } }],
    ['id numérico', { id: 123 }, {}],
    ['sem payments', { transactions: { payments: [] } }, {}],
  ])('%s → invalid_response', async (_caso, order, payment) => {
    const err = await providerError(
      provider(fakeFetch(() => json(orderCreated(order, payment)))).getCharge(ORDER_ID),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('pago sem date_approved usa last_updated_date', async () => {
    const charge = await provider(
      fakeFetch(() =>
        json(
          orderCreated(
            { status: 'processed', last_updated_date: '2026-12-04T15:07:00.000Z' },
            { status: 'processed' },
          ),
        ),
      ),
    ).getCharge(ORDER_ID);

    expect(charge.paidAt?.toISOString()).toBe('2026-12-04T15:07:00.000Z');
  });

  it('pendente com date_approved não ganha paidAt', async () => {
    const charge = await provider(
      fakeFetch(() => json(orderCreated({}, { date_approved: '2026-12-04T15:07:00.000Z' }))),
    ).getCharge(ORDER_ID);

    expect(charge.paidAt).toBeNull();
  });

  it('JSON inválido → invalid_response', async () => {
    const err = await providerError(
      provider(fakeFetch(() => new Response('{"id":', { status: 200 }))).getCharge(ORDER_ID),
    );
    expect(err.code).toBe('invalid_response');
  });

  it('timeout → timeout', async () => {
    const fetchPendurado = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );

    const err = await providerError(
      provider(fetchPendurado, { timeoutMs: 20 }).getCharge(ORDER_ID),
    );

    expect(err.code).toBe('timeout');
  });
});

describe('MercadoPagoProvider: o Access Token nunca vaza', () => {
  const falhas: [string, () => Response | Promise<Response>][] = [
    ['HTTP 401 que ecoa o token', () => json({ message: `invalid token ${ACCESS_TOKEN}` }, 401)],
    ['HTTP 500', () => json({ message: ACCESS_TOKEN }, 500)],
    ['JSON inválido com o token', () => new Response(`<html>${ACCESS_TOKEN}`, { status: 200 })],
    ['resposta malformada com o token', () => json({ id: ACCESS_TOKEN }, 201)],
    ['rede caiu', () => Promise.reject(new TypeError(`connect failed ${ACCESS_TOKEN}`))],
    [
      'abort com o token na razão',
      () => Promise.reject(Object.assign(new Error(ACCESS_TOKEN), { name: 'AbortError' })),
    ],
  ];

  it.each(falhas)('%s: o erro não tem o token (mensagem, stack, JSON)', async (_caso, respond) => {
    const logs = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];

    const err = await providerError(
      provider(vi.fn<typeof fetch>(async () => respond())).createPixCharge(input),
    );

    const exposto = [err.message, String(err.stack), JSON.stringify(err), String(err)].join('\n');
    expect(exposto).not.toContain(ACCESS_TOKEN);
    expect(exposto).not.toContain(EMAIL);
    expect(err).not.toHaveProperty('cause');
    // O adaptador não loga nada: quem loga é a rota, só com o código.
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });

  it('o token vai só no header Authorization, nunca na URL nem no corpo', async () => {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));

    await provider(fetchSpy).createPixCharge(input);
    await provider(fakeFetch(() => json(orderCreated()))).getCharge(ORDER_ID);

    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).not.toContain(ACCESS_TOKEN);
    expect(String(init?.body)).not.toContain(ACCESS_TOKEN);
  });
});

describe('MercadoPagoProvider: travas de ambiente', () => {
  /** Formato de credencial da Orders API (teste e produção começam igual): fictícia. */
  const APP_USR_TOKEN = 'APP_USR-0000000000000000-000000-zzqficticio';

  function build(environment: AppEnvironment, accessToken: string) {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));
    const port = new MercadoPagoProvider({ environment, accessToken, fetch: fetchSpy });
    return { port, fetchSpy };
  }

  it('produção com token TEST-: erro de configuração (500), log error sem o token, sem rede', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { port, fetchSpy } = build('production', ACCESS_TOKEN);

    const err = await port.createPixCharge(input).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PaymentProviderError);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
      level: 'error',
      event: 'config.test_credential',
      component: 'mercadopago',
      error: 'test_access_token',
    });
    expect(String(error.mock.calls[0]?.[0])).not.toContain(ACCESS_TOKEN);
  });

  it('produção com token TEST-: a consulta do webhook (getCharge) também recusa', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { port, fetchSpy } = build('production', ACCESS_TOKEN);

    await expect(port.getCharge(ORDER_ID)).rejects.toThrow('test credential');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['staging', 'development'] as const)('%s aceita o token TEST-', async (environment) => {
    const { port, fetchSpy } = build(environment, ACCESS_TOKEN);

    await port.createPixCharge(input);

    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it.each(['production', 'staging', 'development'] as const)(
    '%s aceita APP_USR- (o prefixo não distingue teste de produção na Orders API)',
    async (environment) => {
      const { port, fetchSpy } = build(environment, APP_USR_TOKEN);

      await port.createPixCharge(input);

      expect(fetchSpy).toHaveBeenCalledOnce();
    },
  );

  it('ENVIRONMENT ausente = produção: recusa o token TEST-', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { port } = build(parseEnvironment(undefined), ACCESS_TOKEN);

    await expect(port.createPixCharge(input)).rejects.toThrow('test credential');
  });
});

describe('MercadoPagoProvider: nome de teste do pagador (sandbox)', () => {
  const APP_USR_TOKEN = 'APP_USR-0000000000000000-000000-zzqficticio';

  function build(environment: AppEnvironment, testPayerFirstName?: string) {
    const fetchSpy = fakeFetch(() => json(orderCreated(), 201));
    const port = new MercadoPagoProvider({
      environment,
      accessToken: APP_USR_TOKEN,
      testPayerFirstName,
      fetch: fetchSpy,
    });
    const sentPayer = () => JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)).payer;
    return { port, fetchSpy, sentPayer };
  }

  it.each(['staging', 'development'] as const)(
    '%s com APRO: manda payer.first_name junto do e-mail',
    async (environment) => {
      const { port, sentPayer } = build(environment, 'APRO');

      await port.createPixCharge(input);

      expect(sentPayer()).toEqual({ email: EMAIL, first_name: 'APRO' });
    },
  );

  it.each([undefined, '', '   '])(
    'sem o nome (%j): payer só com o e-mail, como antes',
    async (value) => {
      const { port, sentPayer } = build('staging', value);

      await port.createPixCharge(input);

      expect(sentPayer()).toEqual({ email: EMAIL });
    },
  );

  it('espaços em volta são ignorados', async () => {
    const { port, sentPayer } = build('staging', ' APRO ');

    await port.createPixCharge(input);

    expect(sentPayer().first_name).toBe('APRO');
  });

  it('produção com o nome definido: erro de configuração (500), log error, sem rede', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { port, fetchSpy } = build('production', 'APRO');

    const err = await port.createPixCharge(input).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PaymentProviderError);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
      level: 'error',
      event: 'config.test_credential',
      component: 'mercadopago',
      error: 'test_payer_first_name',
    });
  });

  it('ENVIRONMENT ausente = produção: também recusa o nome de teste', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { port, fetchSpy } = build(parseEnvironment(undefined), 'APRO');

    await expect(port.createPixCharge(input)).rejects.toThrow('in production');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('produção sem o nome: segue normal (a trava não afeta o caminho real)', async () => {
    const { port, fetchSpy, sentPayer } = build('production');

    await port.createPixCharge(input);

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(sentPayer()).toEqual({ email: EMAIL });
  });

  it.each(['apro', 'A', 'APROVADOAGORA', 'Maria Silva', 'APRO;', 'ÁPRO'])(
    'valor fora do formato (%j): erro de configuração, sem rede',
    async (value) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { port, fetchSpy } = build('staging', value);

      await expect(port.createPixCharge(input)).rejects.toThrow('uppercase letters');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
        level: 'error',
        event: 'config.invalid',
        component: 'mercadopago',
        error: 'test_payer_first_name_format',
      });
      expect(String(error.mock.calls[0]?.[0])).not.toContain(value);
    },
  );

  it('a consulta do webhook (getCharge) não depende do nome, nem em produção', async () => {
    const fetchSpy = fakeFetch(() =>
      json(orderCreated({ status: 'action_required', status_detail: 'waiting_transfer' })),
    );
    const port = new MercadoPagoProvider({
      environment: 'production',
      accessToken: APP_USR_TOKEN,
      testPayerFirstName: 'APRO',
      fetch: fetchSpy,
    });

    await expect(port.getCharge(ORDER_ID)).resolves.toMatchObject({ providerRef: ORDER_ID });
  });
});
