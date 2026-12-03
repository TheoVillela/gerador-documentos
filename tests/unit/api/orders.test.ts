import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { MAX_BODY_BYTES } from '../../../src/api/orders';
import { newDraftOrder, RETENTION_DAYS } from '../../../src/domain/orders';
import type {
  CaptchaResult,
  CaptchaVerifier,
  FileStorage,
  PaymentRepository,
} from '../../../src/domain/ports';
import { generateToken, hashToken, isValidTokenFormat } from '../../../src/domain/token';
import { templates } from '../../../src/templates';
import { FakeClock } from '../helpers/fake-clock';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import {
  CPF_PAGADOR_DIGITOS,
  FakeCaptcha,
  MARCADORES_PESSOAIS,
  reciboFormData,
} from '../../helpers/order-fixtures';

const AGORA = '2026-12-03T15:00:00.000Z';
const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND = { error: 'not_found' };

function setup(captchaResult: CaptchaResult = 'ok') {
  const orders = new InMemoryOrderRepository();
  const captcha = new FakeCaptcha(captchaResult);
  const clock = new FakeClock(AGORA);
  const deps: Deps = {
    orders,
    payments: {} as PaymentRepository,
    files: {} as FileStorage,
    clock,
    captcha,
    templates,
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
      expiresAt: order.expiresAt.toISOString(),
    });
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

  it('pedido vencido e ainda não limpo aparece como expired', async () => {
    const { api, orders, clock } = setup();
    const { token } = await seedOrder(orders);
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
