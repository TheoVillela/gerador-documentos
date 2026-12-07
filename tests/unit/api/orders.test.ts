import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { MAX_BODY_BYTES } from '../../../src/api/orders';
import { newDraftOrder, RETENTION_DAYS, UNPAID_RETENTION_HOURS } from '../../../src/domain/orders';
import { LOCKED_TEXT } from '../../../src/domain/pdf';
import type { DocumentTemplate } from '../../../src/domain/templates';
import type {
  CaptchaResult,
  CaptchaVerifier,
  FileStorage,
  PaymentRepository,
} from '../../../src/domain/ports';
import { generateToken, hashToken, isValidTokenFormat } from '../../../src/domain/token';
import { purgeExpiredOrders } from '../../../src/domain/use-cases/purge-expired-orders';
import { templates } from '../../../src/templates';
import { recibo } from '../../../src/templates/recibo';
import { bodyTexts, encodingsOf, everythingInPdf, readPdf } from '../helpers/pdf-reader';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import {
  CPF_PAGADOR_DIGITOS,
  CPF_RECEBEDOR_DIGITOS,
  CPF_RECEBEDOR_MASCARA,
  FakeCaptcha,
  MARCADORES_PESSOAIS,
  reciboFormData,
} from '../../helpers/order-fixtures';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';

const AGORA = '2026-12-03T15:00:00.000Z';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NOT_FOUND = { error: 'not_found' };

function setup(captchaResult: CaptchaResult = 'ok') {
  const orders = new InMemoryOrderRepository();
  const captcha = new FakeCaptcha(captchaResult);
  const clock = new FakeClock(AGORA);
  const deps: Deps = {
    orders,
    payments: {} as PaymentRepository,
    paymentProvider: new FakePaymentProvider(),
    files: {} as FileStorage,
    clock,
    captcha,
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  const api = createApi(() => deps);
  return { api, deps, orders, captcha, clock };
}

type Api = ReturnType<typeof setup>['api'];

function body(overrides: Record<string, unknown> = {}) {
  return {
    templateId: 'recibo',
    formData: reciboFormData(),
    captchaToken: 'captcha-token-de-teste',
    ...overrides,
  };
}

function post(api: Api, payload: unknown, headers: Record<string, string> = {}) {
  return api.request('/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

function getCurrent(api: Api, authorization?: string) {
  return api.request('/api/orders/current', {
    headers: authorization === undefined ? {} : { authorization },
  });
}

/** Corpo JSON válido como envelope, com `formData` acolchoado até ter exatamente `bytes` bytes. */
function jsonWithSize(bytes: number): string {
  const base = JSON.stringify(body({ formData: { pad: '' } }));
  const pad = 'x'.repeat(bytes - new TextEncoder().encode(base).length);
  const result = JSON.stringify(body({ formData: { pad } }));
  expect(new TextEncoder().encode(result).length).toBe(bytes);
  return result;
}

/** Corpo em stream (sem Content-Length), em pedaços de 1 KB. */
function streamOf(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + 1024));
      offset += 1024;
    },
  });
}

async function seedOrder(orders: InMemoryOrderRepository, overrides = {}) {
  const token = generateToken();
  const order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(token),
      templateId: 'recibo',
      templateVersion: 1,
      formData: reciboFormData(),
      email: 'zzq.ficticio@example.com',
      priceCents: 990,
      now: new Date(AGORA),
    }),
    ...overrides,
  };
  orders.seed(order);
  return { token, order };
}

let logSpies: MockInstance[];

beforeEach(() => {
  logSpies = [
    vi.spyOn(console, 'log').mockImplementation(() => {}),
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Todas as linhas que a API escreveu no console, em qualquer nível. */
function allLogLines(): string[] {
  return logSpies.flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')));
}

function expectNoPersonalData(text: string) {
  for (const marcador of MARCADORES_PESSOAIS) expect(text).not.toContain(marcador);
}

describe('POST /api/orders: sucesso', () => {
  it('responde 201 só com o token', async () => {
    const { api } = setup();

    const res = await post(api, body());

    expect(res.status).toBe(201);
    const json = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(['token']);
    expect(isValidTokenFormat(String(json.token))).toBe(true);
  });

  it('grava o pedido com o hash do token devolvido e o CPF normalizado', async () => {
    const { api, orders } = setup();

    const res = await post(api, body());
    const { token } = (await res.json()) as { token: string };

    const [order] = orders.all();
    expect(order.tokenHash).toBe(await hashToken(token));
    expect(order.formData?.payerDocument).toBe(CPF_PAGADOR_DIGITOS);
    expect(order.status).toBe('draft');
  });

  it('a resposta não contém nenhum dado do formulário', async () => {
    const { api } = setup();

    const res = await post(api, body());

    expectNoPersonalData(await res.text());
  });

  it('aceita content-type com charset', async () => {
    const { api } = setup();

    const res = await post(api, body(), { 'content-type': 'application/json; charset=utf-8' });

    expect(res.status).toBe(201);
  });

  it('aceita content-type em maiúsculas', async () => {
    const { api } = setup();

    const res = await post(api, body(), { 'content-type': 'Application/JSON' });

    expect(res.status).toBe(201);
  });

  it('repassa o IP do cabeçalho cf-connecting-ip ao captcha', async () => {
    const { api, captcha } = setup();

    await post(api, body(), { 'cf-connecting-ip': '203.0.113.7' });

    expect(captcha.calls[0].remoteIp).toBe('203.0.113.7');
  });

  it('sem cf-connecting-ip, o captcha recebe IP null', async () => {
    const { api, captcha } = setup();

    await post(api, body());

    expect(captcha.calls[0].remoteIp).toBeNull();
  });

  it('não confia em X-Forwarded-For para o IP', async () => {
    const { api, captcha } = setup();

    await post(api, body(), { 'x-forwarded-for': '198.51.100.1' });

    expect(captcha.calls[0].remoteIp).toBeNull();
  });
});

describe('POST /api/orders: corpo e envelope', () => {
  it(`corpo com ${MAX_BODY_BYTES + 1} bytes e Content-Length → 413 payload_too_large`, async () => {
    const { api, captcha } = setup();
    const payload = jsonWithSize(MAX_BODY_BYTES + 1);

    const res = await post(api, payload, { 'content-length': String(MAX_BODY_BYTES + 1) });

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(captcha.calls).toEqual([]);
  });

  it(`corpo com ${MAX_BODY_BYTES + 1} bytes em stream, sem Content-Length → 413`, async () => {
    const { api, captcha } = setup();
    const payload = jsonWithSize(MAX_BODY_BYTES + 1);

    const res = await api.request('/api/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: streamOf(payload),
      duplex: 'half',
    } as RequestInit);

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(captcha.calls).toEqual([]);
  });

  it(`corpo com exatamente ${MAX_BODY_BYTES} bytes passa do limite e é interpretado`, async () => {
    const { api } = setup();
    const payload = jsonWithSize(MAX_BODY_BYTES);

    const res = await post(api, payload, { 'content-length': String(MAX_BODY_BYTES) });

    // Passou do bodyLimit; cai na validação do formulário (chave desconhecida).
    expect(res.status).toBe(422);
  });

  it.each([
    ['sem content-type', undefined],
    ['text/plain', 'text/plain'],
    ['form-urlencoded', 'application/x-www-form-urlencoded'],
    ['outro tipo json', 'application/json-patch+json'],
  ])('%s → 415 unsupported_media_type', async (_, contentType) => {
    const { api } = setup();

    const res = await api.request('/api/orders', {
      method: 'POST',
      headers: contentType ? { 'content-type': contentType } : {},
      body: JSON.stringify(body()),
    });

    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it.each([
    ['JSON cortado', '{"templateId": "recibo"'],
    ['corpo vazio', ''],
    ['texto solto', 'nao e json'],
  ])('%s → 400 invalid_json', async (_, raw) => {
    const { api } = setup();

    const res = await post(api, raw);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_json' });
  });

  it.each([
    ['sem templateId', { formData: {}, captchaToken: 't' }],
    ['sem captchaToken', { templateId: 'recibo', formData: {} }],
    ['templateId numérico', body({ templateId: 1 })],
    ['templateId com 65 caracteres', body({ templateId: 'a'.repeat(65) })],
    ['captchaToken com 4097 caracteres', body({ captchaToken: 'a'.repeat(4097) })],
    ['chave extra no envelope', body({ email: 'zzq@example.com' })],
    ['JSON array', [body()]],
    ['JSON null', null],
    ['JSON string', 'recibo'],
  ])('%s → 400 invalid_request', async (_, payload) => {
    const { api, captcha } = setup();

    const res = await post(api, JSON.stringify(payload));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
    expect(captcha.calls).toEqual([]);
  });
});

describe('POST /api/orders: regras do pedido', () => {
  it('template desconhecido → 422 unknown_template, sem chamar o captcha', async () => {
    const { api, captcha } = setup();

    const res = await post(api, body({ templateId: 'nao-existe' }));

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'unknown_template' });
    expect(captcha.calls).toEqual([]);
  });

  it('formulário inválido → 422 invalid_form com os campos, sem chamar o captcha', async () => {
    const { api, captcha, orders } = setup();

    const res = await post(
      api,
      body({ formData: reciboFormData({ receiverDocument: '111.444.777-36', city: '' }) }),
    );

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: 'invalid_form',
      fields: [
        { path: 'receiverDocument', message: 'CPF ou CNPJ inválido.' },
        { path: 'city', message: 'Campo obrigatório.' },
      ],
    });
    expect(captcha.calls).toEqual([]);
    expect(orders.all()).toEqual([]);
  });

  it('chave desconhecida no formulário → 422 sem o nome da chave na resposta', async () => {
    const { api } = setup();
    const chaveComDado = `cpf ${CPF_PAGADOR_DIGITOS} Zzqpagador`;

    const res = await post(api, body({ formData: { ...reciboFormData(), [chaveComDado]: 1 } }));

    expect(res.status).toBe(422);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'invalid_form', fields: [] });
    expectNoPersonalData(text);
  });

  it('sem formData no envelope → 400 invalid_request', async () => {
    const { api } = setup();

    const res = await post(api, { templateId: 'recibo', captchaToken: 't' });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
  });

  it('formData null → 422 invalid_form sem campos', async () => {
    const { api } = setup();

    const res = await post(api, body({ formData: null }));

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'invalid_form', fields: [] });
  });

  it('captcha recusado → 403 captcha_failed e nada gravado', async () => {
    const { api, orders } = setup('rejected');

    const res = await post(api, body());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'captcha_failed' });
    expect(orders.all()).toEqual([]);
  });

  it('captcha indisponível → Retry-After e log em nível warn (problema operacional)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { api } = setup('unavailable');

    const res = await post(api, body());

    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(warn.mock.calls.map((c) => JSON.parse(String(c[0])))).toContainEqual({
      level: 'warn',
      event: 'order.create_rejected',
      error: 'captcha_unavailable',
    });
  });

  it('respostas da API saem com cabeçalhos de segurança (nosniff, no-referrer)', async () => {
    const { api } = setup();

    const res = await post(api, body());

    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('captcha indisponível → 503 captcha_unavailable e nada gravado', async () => {
    const { api, orders } = setup('unavailable');

    const res = await post(api, body());

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'captcha_unavailable' });
    expect(orders.all()).toEqual([]);
  });

  it('falha do banco → 500 internal_error, sem detalhe do erro', async () => {
    const { api, orders } = setup();
    orders.failOnCreate = new Error('D1_ERROR: INSERT INTO orders ... Zzqpagador');

    const res = await post(api, body());

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'internal_error' });
    expect(text).not.toContain('D1_ERROR');
  });

  it('captcha sem segredo configurado → 500 internal_error', async () => {
    const { api, deps } = setup();
    deps.captcha = {
      verify: () => Promise.reject(new Error('TURNSTILE_SECRET_KEY is not configured')),
    } satisfies CaptchaVerifier;

    const res = await post(api, body());

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });
});

describe('GET /api/orders/current', () => {
  it('com o token certo, devolve status, template, versão, preço e prazo em ISO', async () => {
    const { api, orders } = setup();
    const { token, order } = await seedOrder(orders);

    const res = await getCurrent(api, `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: 'draft',
      templateId: 'recibo',
      templateVersion: 1,
      priceCents: 990,
      // Não pago: o prazo real é 48 h depois da criação, não o `expiresAt` de 30 dias.
      expiresAt: new Date(
        order.createdAt.getTime() + UNPAID_RETENTION_HOURS * HOUR_MS,
      ).toISOString(),
    });
  });

  it('pedido pago devolve o prazo de 30 dias (expiresAt)', async () => {
    const { api, orders } = setup();
    const { token, order } = await seedOrder(orders, { status: 'paid' });

    const res = await getCurrent(api, `Bearer ${token}`);

    expect(((await res.json()) as { expiresAt: string }).expiresAt).toBe(
      order.expiresAt.toISOString(),
    );
  });

  it('pedido não pago há 48 h aparece como expired', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders);
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);

    const res = await getCurrent(api, `Bearer ${token}`);

    expect(((await res.json()) as { status: string }).status).toBe('expired');
  });

  it.each(['bearer', 'BEARER'])(
    'aceita o esquema "%s" (não diferencia maiúsculas)',
    async (scheme) => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);

      const res = await getCurrent(api, `${scheme} ${token}`);

      expect(res.status).toBe(200);
    },
  );

  it('a resposta não contém formData, email nem hash do token', async () => {
    const { api, orders } = setup();
    const { token, order } = await seedOrder(orders);

    const res = await getCurrent(api, `Bearer ${token}`);

    const text = await res.text();
    expectNoPersonalData(text);
    expect(text).not.toContain('example.com');
    expect(text).not.toContain(order.tokenHash);
    expect(text).not.toContain(order.id);
  });

  it('pedido pago vencido e ainda não limpo aparece como expired', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders, { status: 'paid' });
    clock.advance(RETENTION_DAYS * DAY_MS);

    const res = await getCurrent(api, `Bearer ${token}`);

    expect(((await res.json()) as { status: string }).status).toBe('expired');
  });

  it('POST seguido de GET com o token devolvido acha o mesmo pedido', async () => {
    const { api } = setup();
    const { token } = (await (await post(api, body())).json()) as { token: string };

    const res = await getCurrent(api, `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('draft');
  });

  describe('não encontrado: sempre a mesma resposta 404', () => {
    async function notFoundFor(authorization: string | undefined) {
      const { api, orders } = setup();
      await seedOrder(orders); // existe um pedido, mas não é o deste token
      const res = await getCurrent(api, authorization);
      return {
        status: res.status,
        body: await res.text(),
        contentType: res.headers.get('content-type'),
        cacheControl: res.headers.get('cache-control'),
      };
    }

    it('sem Authorization, token mal formado e token inexistente dão respostas idênticas', async () => {
      const semHeader = await notFoundFor(undefined);
      const malFormado = await notFoundFor('Bearer abc');
      const inexistente = await notFoundFor(`Bearer ${generateToken()}`);

      expect(semHeader.status).toBe(404);
      expect(JSON.parse(semHeader.body)).toEqual(NOT_FOUND);
      expect(malFormado).toEqual(semHeader);
      expect(inexistente).toEqual(semHeader);
    });

    it.each([
      ['esquema Basic', (t: string) => `Basic ${t}`],
      ['sem esquema', (t: string) => t],
      ['dois espaços', (t: string) => `Bearer  ${t}`],
      ['token com sufixo', (t: string) => `Bearer ${t}x`],
      ['Bearer vazio', () => 'Bearer '],
    ])('%s → 404 not_found', async (_, header) => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);

      const res = await getCurrent(api, header(token));

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    });

    it('o hash do token (vazado do banco) não abre o pedido', async () => {
      const { api, orders } = setup();
      const { order } = await seedOrder(orders);

      const res = await getCurrent(api, `Bearer ${order.tokenHash}`);

      expect(res.status).toBe(404);
    });
  });

  it('não aceita o token na URL (só no cabeçalho)', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);

    const res = await api.request(`/api/orders/${token}`);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
  });
});

describe('Cache-Control: no-store em todas as respostas de /api/orders', () => {
  it.each([
    ['201 sucesso', () => body(), 'ok', 201],
    ['422 template desconhecido', () => body({ templateId: 'nao-existe' }), 'ok', 422],
    ['422 formulário inválido', () => body({ formData: {} }), 'ok', 422],
    ['403 captcha recusado', () => body(), 'rejected', 403],
    ['503 captcha indisponível', () => body(), 'unavailable', 503],
    ['400 envelope inválido', () => ({ x: 1 }), 'ok', 400],
  ] as const)('POST %s', async (_, payload, captcha, status) => {
    const { api } = setup(captcha);

    const res = await post(api, payload());

    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('POST 400 JSON inválido', async () => {
    const { api } = setup();

    const res = await post(api, '{');

    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('POST 415 content-type errado', async () => {
    const { api } = setup();

    const res = await post(api, body(), { 'content-type': 'text/plain' });

    expect(res.status).toBe(415);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('POST 413 corpo grande demais', async () => {
    const { api } = setup();

    const res = await post(api, jsonWithSize(MAX_BODY_BYTES + 1), {
      'content-length': String(MAX_BODY_BYTES + 1),
    });

    expect(res.status).toBe(413);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('POST 500 erro interno', async () => {
    const { api, orders } = setup();
    orders.failOnCreate = new Error('D1_ERROR');

    const res = await post(api, body());

    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('GET 200 e GET 404', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);

    const ok = await getCurrent(api, `Bearer ${token}`);
    const notFound = await getCurrent(api);

    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(notFound.headers.get('cache-control')).toBe('no-store');
  });
});

describe('Logs nunca contêm dados do formulário', () => {
  it('pedido criado: loga evento, id e template, sem dados pessoais', async () => {
    const { api, orders } = setup();

    await post(api, body(), { 'cf-connecting-ip': '203.0.113.7' });

    const lines = allLogLines();
    expect(lines.length).toBeGreaterThan(0);
    const created = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'order.created');
    expect(created).toEqual({
      level: 'info',
      event: 'order.created',
      order_id: orders.all()[0].id,
      template_id: 'recibo',
      template_version: 1,
    });
    expectNoPersonalData(lines.join('\n'));
    expect(lines.join('\n')).not.toContain('203.0.113.7');
  });

  it('pedido criado: o token não aparece no log', async () => {
    const { api } = setup();

    const { token } = (await (await post(api, body())).json()) as { token: string };

    expect(allLogLines().join('\n')).not.toContain(token);
  });

  it.each([
    ['formulário inválido', body({ formData: reciboFormData({ amount: -1 }) }), 'ok'],
    [
      'caractere proibido no texto',
      body({ formData: reciboFormData({ city: 'Zzqcidade <script>' }) }),
      'ok',
    ],
    [
      'chave desconhecida com dado',
      body({ formData: { ...reciboFormData(), 'Zzqpagador 52998224725': 1 } }),
      'ok',
    ],
    ['captcha recusado', body(), 'rejected'],
    ['captcha indisponível', body(), 'unavailable'],
    ['template desconhecido', body({ templateId: 'Zzqcidade' }), 'ok'],
  ] as const)('%s: o log tem só o código do erro', async (_, payload, captcha) => {
    const { api } = setup(captcha);

    await post(api, payload);

    const lines = allLogLines();
    expectNoPersonalData(lines.join('\n'));
    for (const line of lines) {
      expect(Object.keys(JSON.parse(line)).sort()).toEqual(['error', 'event', 'level']);
    }
  });

  it('erro do banco com dado na mensagem: o log tem só o nome do erro', async () => {
    const { api, orders } = setup();
    const erro = new Error(`D1_ERROR: INSERT ... values ('${CPF_PAGADOR_DIGITOS}', 'Zzqpagador')`);
    orders.failOnCreate = erro;

    await post(api, body());

    const lines = allLogLines();
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { level: 'error', event: 'api.unhandled_error', error: 'Error' },
    ]);
    expectNoPersonalData(lines.join('\n'));
  });

  it('GET /current não loga o token', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);

    await getCurrent(api, `Bearer ${token}`);
    await getCurrent(api, `Bearer ${generateToken()}`);

    expect(allLogLines().join('\n')).not.toContain(token);
  });
});

describe('GET /api/orders/current/preview', () => {
  function getPreview(api: Api, authorization?: string) {
    return api.request('/api/orders/current/preview', {
      headers: authorization === undefined ? {} : { authorization },
    });
  }

  it('com o token certo, devolve o PDF com os cabeçalhos de conteúdo privado', async () => {
    const { api, orders } = setup();
    const { token } = await seedOrder(orders);

    const res = await getPreview(api, `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="recibo-previa.pdf"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
  });

  it('prévia gerada: log order.previewed (etapa do funil) só com ids, sem token nem dado', async () => {
    const { api, orders } = setup();
    const { token, order } = await seedOrder(orders);

    await getPreview(api, `Bearer ${token}`);

    const previewed = allLogLines()
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.event === 'order.previewed');
    expect(previewed).toEqual([
      { level: 'info', event: 'order.previewed', order_id: order.id, template_id: 'recibo' },
    ]);
    expect(allLogLines().join(' ')).not.toContain(token);
  });

  it.each([
    ['sem token', undefined],
    ['token mal formado', 'Bearer lixo'],
    ['token desconhecido', `Bearer ${generateToken()}`],
  ])('%s → 404 not_found com no-store', async (_, authorization) => {
    const { api, orders } = setup();
    await seedOrder(orders);

    const res = await getPreview(api, authorization);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('pedido pago vencido → 404 not_found', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders, { status: 'paid' });
    clock.advance(RETENTION_DAYS * DAY_MS);

    const res = await getPreview(api, `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
  });

  it('pedido não pago há 48 h → 404 not_found (o mesmo dos demais)', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders, { status: 'awaiting_payment' });
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);

    const res = await getPreview(api, `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
  });

  it('falha na geração → 500 preview_failed, log com o id do pedido e o nome do erro', async () => {
    const { api, orders } = setup();
    // Dado gravado que o schema não aceita mais: generate lança ZodError.
    const { token, order } = await seedOrder(orders, {
      formData: reciboFormData({ receiverDocument: '529.982.247-24' }),
    });

    const res = await getPreview(api, `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'preview_failed' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const logs = allLogLines().join('\n');
    expect(logs).toContain('"event":"order.preview_failed"');
    expect(logs).toContain('"error":"ZodError"');
    expect(logs).toContain(`"order_id":"${order.id}"`);
    expectNoPersonalData(logs);
    expect(logs).not.toContain(token);
  });
});

describe('GET /api/orders/current/preview: pior caso', () => {
  function getPreview(api: Api, authorization?: string, init: RequestInit = {}) {
    return api.request('/api/orders/current/preview', {
      ...init,
      headers: authorization === undefined ? {} : { authorization },
    });
  }

  /** Tudo que identifica uma resposta (para comparar os 404 entre si). */
  async function snapshotOf(res: Response) {
    return {
      status: res.status,
      body: await res.text(),
      contentType: res.headers.get('content-type'),
      cacheControl: res.headers.get('cache-control'),
      contentDisposition: res.headers.get('content-disposition'),
    };
  }

  /** Um template que falha na geração com dado pessoal na mensagem do erro. */
  function failingTemplates(error: Error): Deps['templates'] {
    const broken: DocumentTemplate = {
      ...recibo,
      generate: async () => {
        throw error;
      },
    };
    return { ...templates, latest: () => broken, get: () => broken };
  }

  describe('cabeçalho Authorization', () => {
    it.each(['Bearer', 'bearer', 'BEARER', 'bEaReR'])(
      'esquema "%s" (não diferencia maiúsculas) → 200',
      async (scheme) => {
        const { api, orders } = setup();
        const { token } = await seedOrder(orders);

        const res = await getPreview(api, `${scheme} ${token}`);

        expect(res.status).toBe(200);
      },
    );

    it('espaços nas pontas do valor são removidos pelo Fetch (Headers) → 200', async () => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);

      const res = await getPreview(api, `  Bearer ${token}  `);

      expect(res.status).toBe(200);
    });

    it('todos os casos de não encontrado dão exatamente a mesma resposta 404 com no-store', async () => {
      const { api, orders } = setup();
      const { token, order } = await seedOrder(orders);
      const vencido = await seedOrder(orders, {
        expiresAt: new Date(new Date(AGORA).getTime() - 1),
      });
      const statusExpired = await seedOrder(orders, { status: 'expired' });
      const apagado = await seedOrder(orders, { formData: null });

      const headers: [string, string | undefined][] = [
        ['sem Authorization', undefined],
        ['Bearer vazio', 'Bearer '],
        ['esquema Basic', `Basic ${token}`],
        ['sem esquema', token],
        ['dois espaços', `Bearer  ${token}`],
        ['tab no lugar do espaço', `Bearer\t${token}`],
        ['token com sufixo', `Bearer ${token}x`],
        ['token truncado', `Bearer ${token.slice(0, -1)}`],
        ['dois tokens', `Bearer ${token} ${token}`],
        ['token em maiúsculas', `Bearer ${token.toUpperCase()}`],
        ['hash do token (vazado do banco)', `Bearer ${order.tokenHash}`],
        ['token mal formado', 'Bearer lixo'],
        ['token muito longo', `Bearer ${'a'.repeat(8000)}`],
        ['token desconhecido', `Bearer ${generateToken()}`],
        ['pedido vencido', `Bearer ${vencido.token}`],
        ['status expired', `Bearer ${statusExpired.token}`],
        ['dados já apagados', `Bearer ${apagado.token}`],
      ];
      const responses = [];
      for (const [caso, authorization] of headers) {
        responses.push({ caso, ...(await snapshotOf(await getPreview(api, authorization))) });
      }

      const esperado = {
        status: 404,
        body: JSON.stringify(NOT_FOUND),
        contentType: 'application/json',
        cacheControl: 'no-store',
        contentDisposition: null,
      };
      for (const r of responses) expect(r).toEqual({ caso: r.caso, ...esperado });
    });

    it('token na query string não é aceito (só no cabeçalho)', async () => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);

      const res = await api.request(`/api/orders/current/preview?token=${token}`);

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    });
  });

  describe('sucesso', () => {
    it.each(['draft', 'awaiting_payment', 'paid', 'delivered'] as const)(
      'pedido em %s dentro do prazo → 200 com o PDF',
      async (status) => {
        const { api, orders } = setup();
        const { token } = await seedOrder(orders, { status });

        const res = await getPreview(api, `Bearer ${token}`);

        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/pdf');
      },
    );

    it('cabeçalhos: inline com nome fixo, nosniff, no-store e nenhum dado pessoal', async () => {
      const { api, orders } = setup();
      const { token, order } = await seedOrder(orders);

      const res = await getPreview(api, `Bearer ${token}`);

      expect(res.headers.get('content-disposition')).toBe('inline; filename="recibo-previa.pdf"');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('cache-control')).toBe('no-store');
      // Aberto direto por URL, o PDF roda sem script nem origem.
      expect(res.headers.get('content-security-policy')).toBe('sandbox');
      const allHeaders = JSON.stringify([...res.headers.entries()]);
      expectNoPersonalData(allHeaders);
      expect(allHeaders).not.toContain(token);
      expect(allHeaders).not.toContain(order.id);
    });

    it('o PDF devolvido é a prévia do pedido: com caixa, sem nome nem CPF de quem recebe', async () => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);

      const res = await getPreview(api, `Bearer ${token}`);
      const bytes = new Uint8Array(await res.arrayBuffer());

      const { pages } = await readPdf(bytes);
      const text = pages.flatMap((p) => bodyTexts(p).map((t) => t.text)).join(' ');
      expect(text).toContain('Zzqpagador'); // é o pedido certo
      expect(text).toContain(LOCKED_TEXT);
      const dump = await everythingInPdf(bytes);
      for (const hidden of ['Zzqrecebedora', CPF_RECEBEDOR_MASCARA, CPF_RECEBEDOR_DIGITOS]) {
        for (const encoded of encodingsOf(hidden)) expect(dump).not.toContain(encoded);
      }
    });

    it('a prévia não altera o pedido (status, dados e pdfKey continuam iguais)', async () => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);
      const antes = orders.all();

      await getPreview(api, `Bearer ${token}`);

      expect(orders.all()).toEqual(antes);
    });

    it('sucesso e 404 não logam o token nem dados do formulário', async () => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);

      await getPreview(api, `Bearer ${token}`);
      await getPreview(api, `Bearer ${generateToken()}`);

      const logs = allLogLines().join('\n');
      expect(logs).not.toContain(token);
      expectNoPersonalData(logs);
    });
  });

  describe('falha na geração → 500', () => {
    it('o log tem só level, event, id do pedido e o nome do erro, mesmo com dado pessoal na mensagem', async () => {
      const { api, orders, deps } = setup();
      const { token, order } = await seedOrder(orders);
      deps.templates = failingTemplates(
        new TypeError(`falhou em Zzqpagador ${CPF_PAGADOR_DIGITOS} token=${token}`),
      );

      await getPreview(api, `Bearer ${token}`);

      const lines = allLogLines();
      expect(lines.map((l) => JSON.parse(l))).toEqual([
        { level: 'error', event: 'order.preview_failed', order_id: order.id, error: 'TypeError' },
      ]);
      const logs = lines.join('\n');
      expectNoPersonalData(logs);
      expect(logs).not.toContain(token);
      expect(logs).not.toContain(order.tokenHash);
    });

    it('a resposta é só { error: "preview_failed" }, sem mensagem, nome do erro nem stack', async () => {
      const { api, orders, deps } = setup();
      const { token } = await seedOrder(orders);
      deps.templates = failingTemplates(new RangeError(`Zzqpagador ${CPF_PAGADOR_DIGITOS}`));

      const res = await getPreview(api, `Bearer ${token}`);

      expect(res.status).toBe(500);
      expect(res.headers.get('content-type')).toBe('application/json');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('content-disposition')).toBeNull();
      const text = await res.text();
      expect(text).toBe(JSON.stringify({ error: 'preview_failed' }));
    });

    it('template da versão gravada sumiu do registro → 500 preview_failed com log "Error"', async () => {
      const { api, orders } = setup();
      const { token, order } = await seedOrder(orders, { templateVersion: 99 });

      const res = await getPreview(api, `Bearer ${token}`);

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'preview_failed' });
      expect(allLogLines().map((l) => JSON.parse(l))).toEqual([
        { level: 'error', event: 'order.preview_failed', order_id: order.id, error: 'Error' },
      ]);
    });

    it('falha do banco na busca vai para o tratador global: 500 internal_error, sem detalhe no log', async () => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);
      vi.spyOn(orders, 'findByTokenHash').mockRejectedValue(
        new Error(`D1_ERROR: SELECT ... Zzqpagador ${CPF_PAGADOR_DIGITOS}`),
      );

      const res = await getPreview(api, `Bearer ${token}`);

      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'internal_error' });
      const lines = allLogLines();
      expect(lines.map((l) => JSON.parse(l))).toEqual([
        { level: 'error', event: 'api.unhandled_error', error: 'Error' },
      ]);
      const logs = lines.join('\n');
      expectNoPersonalData(logs);
      expect(logs).not.toContain(token);
    });
  });

  describe('outros métodos', () => {
    it('HEAD responde como o GET (status e cabeçalhos), sem corpo', async () => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);

      const res = await getPreview(api, `Bearer ${token}`, { method: 'HEAD' });

      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    });

    it.each(['POST', 'PUT', 'DELETE'])('%s → 404 not_found, sem gerar PDF', async (method) => {
      const { api, orders } = setup();
      const { token } = await seedOrder(orders);
      const generate = vi.spyOn(recibo, 'generate');

      const res = await getPreview(api, `Bearer ${token}`, { method });

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
      expect(generate).not.toHaveBeenCalled();
    });
  });
});

describe('Acesso depois do prazo de retenção (LGPD, relógio falso)', () => {
  function getPreview(api: Api, authorization?: string) {
    return api.request('/api/orders/current/preview', {
      headers: authorization === undefined ? {} : { authorization },
    });
  }

  const noStorage: FileStorage = {
    put: async () => {},
    get: async () => null,
    delete: async () => {},
  };

  const H47_59_59 = 47 * HOUR_MS + 59 * 60 * 1000 + 59 * 1000;

  it.each(['draft', 'awaiting_payment'] as const)(
    '%s com 47:59:59: o resumo mostra o status real e a prévia sai (200)',
    async (status) => {
      const { api, orders, clock } = setup();
      const { token } = await seedOrder(orders, { status });
      clock.advance(H47_59_59);

      const summary = await getCurrent(api, `Bearer ${token}`);
      const preview = await getPreview(api, `Bearer ${token}`);

      expect(((await summary.json()) as { status: string }).status).toBe(status);
      expect(preview.status).toBe(200);
    },
  );

  it('não pago com 48 h e o cron ainda não rodou: resumo expired e prévia 404', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders, { status: 'awaiting_payment' });
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);

    const summary = await getCurrent(api, `Bearer ${token}`);
    const preview = await getPreview(api, `Bearer ${token}`);

    expect(summary.status).toBe(200);
    expect(((await summary.json()) as { status: string }).status).toBe('expired');
    expect(preview.status).toBe(404);
    expect(await preview.json()).toEqual(NOT_FOUND);
  });

  it('depois que o cron limpou: resumo 200 expired, sem dado pessoal, e prévia 404', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders, { status: 'awaiting_payment' });
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);
    await purgeExpiredOrders({ orders, files: noStorage, clock }, { batchSize: 10, maxBatches: 1 });

    const summary = await getCurrent(api, `Bearer ${token}`);
    const summaryText = await summary.text();
    const preview = await getPreview(api, `Bearer ${token}`);

    expect(summary.status).toBe(200);
    expect((JSON.parse(summaryText) as { status: string }).status).toBe('expired');
    expectNoPersonalData(summaryText);
    expect(summaryText).not.toContain('zzq.ficticio@example.com');
    expect(preview.status).toBe(404);
    expect(await preview.json()).toEqual(NOT_FOUND);
  });

  it('o status do resumo é o mesmo antes e depois da limpeza (expired nos dois)', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders, { status: 'draft' });
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);
    const antes = (await (await getCurrent(api, `Bearer ${token}`)).json()) as {
      status: string;
    };

    await purgeExpiredOrders({ orders, files: noStorage, clock }, { batchSize: 10, maxBatches: 1 });
    const depois = (await (await getCurrent(api, `Bearer ${token}`)).json()) as {
      status: string;
    };

    expect(antes.status).toBe('expired');
    expect(depois.status).toBe(antes.status);
  });

  it('token errado continua 404 depois da limpeza (não vira outra resposta)', async () => {
    const { api, orders, clock } = setup();
    await seedOrder(orders, { status: 'draft' });
    clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);
    await purgeExpiredOrders({ orders, files: noStorage, clock }, { batchSize: 10, maxBatches: 1 });

    const res = await getCurrent(api, `Bearer ${generateToken()}`);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(NOT_FOUND);
  });

  it('pago com 3 dias: resumo com o status real e a prévia ainda sai', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders, { status: 'paid' });
    clock.advance(3 * DAY_MS);

    const summary = await getCurrent(api, `Bearer ${token}`);
    const preview = await getPreview(api, `Bearer ${token}`);

    expect(((await summary.json()) as { status: string }).status).toBe('paid');
    expect(preview.status).toBe(200);
  });
});
