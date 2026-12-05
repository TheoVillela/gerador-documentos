import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps, EmailConfig } from '../../../src/api/deps';
import { newDraftOrder, RETENTION_DAYS, type Order } from '../../../src/domain/orders';
import type { Payment } from '../../../src/domain/payments/payment';
import type { Mailer } from '../../../src/domain/ports';
import { generateToken, hashToken } from '../../../src/domain/token';
import { purgeExpiredOrders } from '../../../src/domain/use-cases/purge-expired-orders';
import { EmailSendError, ResendMailer } from '../../../src/infra/email/resend';
import { templates } from '../../../src/templates';
import { FakeCaptcha, MARCADORES_PESSOAIS, reciboFormData } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { FakeMailer, tokenFromMessage } from '../helpers/fake-mailer';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { InMemoryFileStorage } from '../helpers/in-memory-file-storage';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { InMemoryPaymentRepository } from '../helpers/in-memory-payment-repository';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';

const AGORA = '2026-12-04T15:00:00.000Z';
const REF = 'ORDTESTEMAIL1';
const SITE = 'https://docgen.example';
const EMAIL = 'zzq.ficticio@example.com';
const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND = { error: 'not_found' };

async function setup(mailer: Mailer = new FakeMailer()) {
  const orders = new InMemoryOrderRepository();
  const payments = new InMemoryPaymentRepository(orders);
  const provider = new FakePaymentProvider();
  provider.webhookResult = { ok: true, providerRef: REF };
  const clock = new FakeClock(AGORA);
  const files = new InMemoryFileStorage();
  let email: EmailConfig = { enabled: true, mailer, siteUrl: SITE };
  const deps = (): Deps => ({
    orders,
    payments,
    paymentProvider: provider,
    files,
    clock,
    captcha: new FakeCaptcha('ok'),
    templates,
    email,
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  });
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
    status: 'awaiting_payment',
  };
  orders.seed(order);
  const payment: Payment = {
    id: crypto.randomUUID(),
    orderId: order.id,
    provider: 'mercadopago',
    providerRef: REF,
    method: 'pix',
    amountCents: 990,
    status: 'pending',
    createdAt: new Date(AGORA),
    paidAt: null,
    pixCopyPaste: '00020126BRCODEFICTICIO6304ABCD',
    pixQrPngBase64: null,
    pixExpiresAt: new Date(new Date(AGORA).getTime() + 30 * 60 * 1000),
  };
  payments.seed(payment);
  provider.charges.set(REF, {
    providerRef: REF,
    status: 'paid',
    amountCents: 990,
    paidAt: new Date(AGORA),
  });
  const api = createApi(() => deps());

  const webhook = () =>
    api.request(`/api/webhooks/pix?data.id=${REF}&type=order`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Signature': 'ts=1,v1=assinatura-ficticia',
      },
      body: JSON.stringify({ type: 'order', data: { id: REF } }),
    });
  const get = (path: string, token: string) =>
    api.request(`/api/orders/current${path}`, { headers: { authorization: `Bearer ${token}` } });

  return {
    orders,
    files,
    clock,
    order,
    tabToken,
    webhook,
    get,
    setEmail: (config: EmailConfig) => {
      email = config;
    },
  };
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

function logLines(): Record<string, unknown>[] {
  return logSpies.flatMap((spy) => spy.mock.calls.map((args) => JSON.parse(String(args[0]))));
}

function allLogText(): string {
  return logSpies
    .flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')))
    .join('\n');
}

/** Nada da pessoa nem do link no log: e-mail, token (da aba e do e-mail), link, formulário. */
function expectCleanLogs(...secrets: string[]) {
  const text = allLogText();
  for (const s of [...MARCADORES_PESSOAIS, EMAIL, 'zzq.ficticio', SITE, '/pedido/#', ...secrets]) {
    expect(text).not.toContain(s);
  }
}

describe('Webhook confirmado → e-mail com o link', () => {
  it('manda um e-mail, antes da entrega, com um token diferente do da aba; log email.sent', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);

    const res = await t.webhook();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const message = mailer.only();
    expect(message.to).toBe(EMAIL);
    const emailToken = tokenFromMessage(message);
    expect(emailToken).not.toBe(t.tabToken);
    const stored = await t.orders.findById(t.order.id);
    expect(stored?.emailTokenHash).toBe(await hashToken(emailToken));
    expect(logLines().map((l) => l.event)).toEqual([
      'payment.confirmed',
      'email.started',
      'email.sent',
      'delivery.started',
      'order.delivered',
    ]);
    expect(logLines()).toContainEqual({
      level: 'info',
      event: 'email.started',
      order_id: t.order.id,
    });
    expect(logLines()).toContainEqual({ level: 'info', event: 'email.sent', order_id: t.order.id });
    expectCleanLogs(emailToken, t.tabToken);
  });

  it('o e-mail sai antes da geração do PDF (o pedido ainda está paid, nada no storage)', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);
    const seen: { status: string | undefined; files: number }[] = [];
    mailer.beforeSend = async () => {
      seen.push({
        status: (await t.orders.findById(t.order.id))?.status,
        files: t.files.putCalls.length,
      });
    };

    await t.webhook();

    expect(seen).toEqual([{ status: 'paid', files: 0 }]);
    expect((await t.orders.findById(t.order.id))?.status).toBe('delivered');
  });

  it('o token do e-mail abre o resumo, a prévia e o download', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);
    await t.webhook();
    const emailToken = tokenFromMessage(mailer.only());

    const summary = await t.get('', emailToken);
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({ status: 'delivered', templateId: 'recibo' });

    const preview = await t.get('/preview', emailToken);
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toContain('application/pdf');

    const download = await t.get('/download', emailToken);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toContain('attachment');

    // O da aba continua valendo.
    expect((await t.get('/download', t.tabToken)).status).toBe(200);
  });

  it('token errado (bem formado ou não) dá o mesmo 404 do resumo, da prévia e do download', async () => {
    const t = await setup();
    await t.webhook();

    for (const path of ['', '/preview', '/download']) {
      for (const token of [generateToken(), 'lixo']) {
        const res = await t.get(path, token);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual(NOT_FOUND);
      }
    }
  });

  it('webhook repetido não manda outro e-mail', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);

    expect((await t.webhook()).status).toBe(200);
    expect((await t.webhook()).status).toBe(200);

    expect(mailer.attempts).toBe(1);
  });

  it.each<[string, Error]>([
    ['HTTP 500', new EmailSendError('http_error', 500)],
    ['timeout', new EmailSendError('timeout')],
    ['erro qualquer', new TypeError(`falhou para ${EMAIL}`)],
  ])('falha do Resend (%s) não muda a resposta do webhook nem o download', async (_, error) => {
    const mailer = new FakeMailer();
    mailer.failWith = error;
    const t = await setup(mailer);

    const res = await t.webhook();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await t.orders.findById(t.order.id))?.status).toBe('delivered');
    expect((await t.get('/download', t.tabToken)).status).toBe(200);
    const failed = logLines().find((l) => l.event === 'email.failed');
    expect(failed).toMatchObject({ level: 'error', order_id: t.order.id });
    expect(Object.keys(failed ?? {}).sort()).toEqual(
      error instanceof EmailSendError && error.httpStatus !== null
        ? ['error', 'event', 'level', 'order_id', 'status']
        : ['error', 'event', 'level', 'order_id'],
    );
    expectCleanLogs(t.tabToken);
  });

  it('timeout de verdade no ResendMailer (fetch que nunca responde): webhook 200, log email.failed timeout', async () => {
    const neverResponds = (_: Parameters<typeof fetch>[0], init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const mailer = new ResendMailer({
      apiKey: 're_zzqficticio',
      from: 'DocGen <onboarding@resend.dev>',
      fetch: neverResponds,
      timeoutMs: 20,
    });
    const t = await setup(mailer);

    const res = await t.webhook();

    expect(res.status).toBe(200);
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'email.failed',
      order_id: t.order.id,
      error: 'timeout',
    });
    expect((await t.get('/download', t.tabToken)).status).toBe(200);
    expectCleanLogs('re_zzqficticio');
  });

  it('entrega do PDF falhou: o e-mail sai mesmo assim (o link gera o PDF no download)', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);
    t.files.failOnPut = new Error('R2 fora');

    expect((await t.webhook()).status).toBe(200);

    expect(mailer.sent).toHaveLength(1);
    expect((await t.orders.findById(t.order.id))?.status).toBe('paid');
    t.files.failOnPut = null;
    const download = await t.get('/download', tokenFromMessage(mailer.only()));
    expect(download.status).toBe(200);
  });

  it('banco fora ao gravar o token: webhook 200, log email.failed com o nome do erro', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);
    t.orders.failOnSetEmailTokenHash = new Error(`D1_ERROR ${EMAIL}`);

    expect((await t.webhook()).status).toBe(200);

    expect(mailer.attempts).toBe(0);
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'email.failed',
      order_id: t.order.id,
      error: 'Error',
    });
    expectCleanLogs();
  });

  it('sem RESEND_API_KEY: webhook 200, PDF entregue, e-mail pulado com warn', async () => {
    const t = await setup();
    t.setEmail({ enabled: false, reason: 'api_key_missing' });

    expect((await t.webhook()).status).toBe(200);

    expect((await t.orders.findById(t.order.id))?.emailTokenHash).toBeNull();
    expect(logLines()).toContainEqual({
      level: 'warn',
      event: 'email.skipped',
      order_id: t.order.id,
      error: 'api_key_missing',
    });
  });

  it('SITE_URL inválida: e-mail pulado com error (erro de deploy)', async () => {
    const t = await setup();
    t.setEmail({ enabled: false, reason: 'site_url_invalid' });

    expect((await t.webhook()).status).toBe(200);

    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'email.skipped',
      order_id: t.order.id,
      error: 'site_url_invalid',
    });
  });

  it('o corpo do e-mail não tem nada do formulário', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);
    await t.webhook();
    const { subject, text, html } = mailer.only();

    for (const marcador of MARCADORES_PESSOAIS) {
      expect(`${subject}${text}${html}`).not.toContain(marcador);
    }
  });

  it('limpeza LGPD: zera o hash do e-mail e o link para de funcionar', async () => {
    const mailer = new FakeMailer();
    const t = await setup(mailer);
    await t.webhook();
    const emailToken = tokenFromMessage(mailer.only());
    expect((await t.get('', emailToken)).status).toBe(200);

    t.clock.advance(RETENTION_DAYS * DAY_MS);
    await purgeExpiredOrders(
      { orders: t.orders, files: t.files, clock: t.clock },
      { batchSize: 10, maxBatches: 1 },
    );

    expect((await t.orders.findById(t.order.id))?.emailTokenHash).toBeNull();
    for (const path of ['', '/preview', '/download']) {
      const res = await t.get(path, emailToken);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    }
  });
});

describe('Webhook confirmado com o ResendMailer de verdade (fetch falso)', () => {
  const API_KEY = 're_zzqficticio_chave_secreta';

  function resendWith(fetchFn: typeof fetch) {
    return new ResendMailer({
      apiKey: API_KEY,
      from: 'DocGen <onboarding@resend.dev>',
      fetch: fetchFn,
      timeoutMs: 50,
    });
  }

  it.each([401, 422, 429, 500, 503])(
    'Resend responde %i com corpo que repete chave e destinatário: webhook 200 e log email.failed só com código e status',
    async (status) => {
      const leaky = JSON.stringify({ message: `bad key ${API_KEY} for ${EMAIL}`, name: 'zzqerro' });
      const t = await setup(resendWith(async () => new Response(leaky, { status })));

      const res = await t.webhook();

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(logLines()).toContainEqual({
        level: 'error',
        event: 'email.failed',
        order_id: t.order.id,
        error: 'http_error',
        status: String(status),
      });
      expectCleanLogs(API_KEY, 'zzqerro', 'bad key', t.tabToken);
    },
  );

  it('rede fora (fetch rejeita citando a chave): webhook 200, log email.failed network sem a chave', async () => {
    const t = await setup(
      resendWith(async () => {
        throw new TypeError(`connect ECONNREFUSED Bearer ${API_KEY}`);
      }),
    );

    expect((await t.webhook()).status).toBe(200);

    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'email.failed',
      order_id: t.order.id,
      error: 'network',
    });
    expectCleanLogs(API_KEY, 'ECONNREFUSED');
  });

  it('a requisição ao Resend leva o link exato e a chave de idempotência do pedido', async () => {
    const calls: RequestInit[] = [];
    const t = await setup(
      resendWith(async (_url, init) => {
        if (init) calls.push(init);
        return Response.json({ id: 'msg-1' });
      }),
    );

    await t.webhook();

    expect(calls).toHaveLength(1);
    const headers = new Headers(calls[0]?.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
    expect(headers.get('idempotency-key')).toBe(`order-link/${t.order.id}`);
    expect(headers.get('content-type')).toBe('application/json');
    const body = String(calls[0]?.body);
    expect(body).toMatch(/"to":\["zzq\.ficticio@example\.com"\]/);
    expect(body).toMatch(/https:\/\/docgen\.example\/pedido\/#[A-Za-z0-9_-]{43}/);
    for (const marcador of MARCADORES_PESSOAIS) expect(body).not.toContain(marcador);
    expectCleanLogs(API_KEY);
  });

  it('sem remetente (EMAIL_FROM vazio): e-mail pulado com error, webhook 200', async () => {
    const t = await setup();
    t.setEmail({ enabled: false, reason: 'sender_missing' });

    expect((await t.webhook()).status).toBe(200);

    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'email.skipped',
      order_id: t.order.id,
      error: 'sender_missing',
    });
  });

  it('e-mail desligado: nenhum hash gravado, então o pedido não ganha um segundo token', async () => {
    const t = await setup();
    t.setEmail({ enabled: false, reason: 'site_url_invalid' });

    await t.webhook();

    expect((await t.orders.findById(t.order.id))?.emailTokenHash).toBeNull();
    expect((await t.orders.findById(t.order.id))?.status).toBe('delivered');
  });
});
