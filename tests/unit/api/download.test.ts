import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { DOWNLOAD_RETRY_AFTER_SECONDS } from '../../../src/api/orders';
import { filenameFromDisposition } from '../../../src/components/order/download';
import {
  newDraftOrder,
  RETENTION_DAYS,
  UNPAID_RETENTION_HOURS,
  type Order,
} from '../../../src/domain/orders';
import { LOCKED_TEXT, WATERMARK_TEXT } from '../../../src/domain/pdf';
import type { PaymentRepository } from '../../../src/domain/ports';
import { generateToken, hashToken } from '../../../src/domain/token';
import { downloadFilename } from '../../../src/domain/use-cases/download-order';
import { templates } from '../../../src/templates';
import { FakeCaptcha, MARCADORES_PESSOAIS, reciboFormData } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { InMemoryFileStorage } from '../helpers/in-memory-file-storage';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { bodyTexts, readPdf } from '../helpers/pdf-reader';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';

const AGORA = '2026-12-04T15:00:00.000Z';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const NOT_FOUND = { error: 'not_found' };

function setup() {
  const orders = new InMemoryOrderRepository();
  const files = new InMemoryFileStorage();
  const clock = new FakeClock(AGORA);
  const deps: Deps = {
    orders,
    payments: {} as PaymentRepository,
    paymentProvider: new FakePaymentProvider(),
    files,
    clock,
    captcha: new FakeCaptcha('ok'),
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  const api = createApi(() => deps);
  const download = (authorization?: string) =>
    api.request('/api/orders/current/download', {
      headers: authorization === undefined ? {} : { authorization },
    });
  return { api, deps, orders, files, clock, download };
}

async function seed(t: ReturnType<typeof setup>, overrides: Partial<Order> = {}) {
  const token = generateToken();
  const order: Order = {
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
    status: 'paid',
    ...overrides,
  };
  t.orders.seed(order);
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

function logLines(): Record<string, unknown>[] {
  return logSpies.flatMap((spy) => spy.mock.calls.map((args) => JSON.parse(String(args[0]))));
}

function allLogText(): string {
  return logSpies
    .flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')))
    .join('\n');
}

describe('GET /api/orders/current/download', () => {
  it("paid: entrega na hora e devolve o PDF final (sem marca d'água nem caixa bloqueada)", async () => {
    const t = setup();
    const { token, order } = await seed(t);

    const res = await t.download(`Bearer ${token}`);

    expect(res.status).toBe(200);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { pages } = await readPdf(bytes);
    const text = pages.flatMap((p) => p.texts.map((x) => x.text)).join(' ');
    expect(text).not.toContain(WATERMARK_TEXT);
    expect(text).not.toContain(LOCKED_TEXT);
    expect(pages.flatMap((p) => bodyTexts(p).map((x) => x.text)).join(' ')).toContain(
      'Zzqrecebedora',
    );
    const saved = await t.orders.findById(order.id);
    expect(saved?.status).toBe('delivered');
    expect(t.files.keys()).toEqual([saved?.pdfKey]);
    expect(logLines().map((l) => l.event)).toEqual(['order.delivered', 'order.downloaded']);
  });

  it('delivered: lê o PDF guardado, sem gerar de novo', async () => {
    const t = setup();
    const stored = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
    await t.files.put('pdf/guardado', stored, 'application/pdf');
    const { token } = await seed(t, { status: 'delivered', pdfKey: 'pdf/guardado' });

    const res = await t.download(`Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(stored);
    expect(t.files.putCalls).toEqual(['pdf/guardado']); // só o do seed
  });

  it('cabeçalhos: attachment com nome fixo, application/pdf, no-store, nosniff, sem dado pessoal', async () => {
    const t = setup();
    const { token, order } = await seed(t);

    const res = await t.download(`Bearer ${token}`);

    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="recibo.pdf"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // Aberto direto por URL, o PDF roda sem script nem origem.
    expect(res.headers.get('content-security-policy')).toBe('sandbox');
    const allHeaders = JSON.stringify([...res.headers.entries()]);
    for (const marcador of MARCADORES_PESSOAIS) expect(allHeaders).not.toContain(marcador);
    expect(allHeaders).not.toContain(token);
    expect(allHeaders).not.toContain(order.id);
    expect(allHeaders).not.toContain('pdf/');
  });

  it.each([
    ['recibo', 'recibo.pdf'],
    ['contrato-de-aluguel', 'contrato-de-aluguel.pdf'],
    ['Recibo', 'documento.pdf'],
    ['recibo"; filename="x.exe', 'documento.pdf'],
    ['../recibo', 'documento.pdf'],
    ['a'.repeat(65), 'documento.pdf'],
    ['', 'documento.pdf'],
  ])('downloadFilename(%j) → %s (nada fora do slug entra no cabeçalho)', (templateId, nome) => {
    expect(downloadFilename(templateId)).toBe(nome);
  });

  it('templateId fora do formato no banco: Content-Disposition com documento.pdf', async () => {
    const t = setup();
    await t.files.put('pdf/x', new Uint8Array([1]), 'application/pdf');
    const { token } = await seed(t, {
      status: 'delivered',
      pdfKey: 'pdf/x',
      templateId: `recibo"${String.fromCharCode(13, 10)}X-Injetado: 1`,
    });

    const res = await t.download(`Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="documento.pdf"');
  });

  it('delivered: lê direto pela pdfKey, sem passar pela entrega', async () => {
    const t = setup();
    await t.files.put('pdf/direto', new Uint8Array([7]), 'application/pdf');
    const { token } = await seed(t, { status: 'delivered', pdfKey: 'pdf/direto' });
    const findById = vi.spyOn(t.orders, 'findById');

    const res = await t.download(`Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(findById).not.toHaveBeenCalled();
  });

  describe('PDF órfão vira log delivery.orphan_pdf (só order_id)', () => {
    it('banco falha no markDelivered e o apagamento falha: 503 + delivery.failed + orphan_pdf', async () => {
      const t = setup();
      const { token, order } = await seed(t);
      vi.spyOn(t.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1'));
      t.files.failOnDelete = new Error('R2 fora');

      const res = await t.download(`Bearer ${token}`);

      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'delivery_pending' });
      expect(logLines()).toContainEqual({
        level: 'error',
        event: 'delivery.orphan_pdf',
        order_id: order.id,
      });
      expect(allLogText()).not.toContain('pdf/');
    });

    it('pedido apagado no meio da entrega e o apagamento falha: 503 + orphan_pdf', async () => {
      const t = setup();
      const { token, order } = await seed(t);
      t.files.beforePut = async () => {
        await t.orders.erasePersonalData({ id: order.id, status: 'paid', pdfKey: null });
      };
      t.files.failOnDelete = new Error('R2 fora');

      const res = await t.download(`Bearer ${token}`);

      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe(String(DOWNLOAD_RETRY_AFTER_SECONDS));
      expect(logLines()).toContainEqual({
        level: 'warn',
        event: 'delivery.skipped',
        order_id: order.id,
        error: 'order_changed',
      });
      expect(logLines()).toContainEqual({
        level: 'error',
        event: 'delivery.orphan_pdf',
        order_id: order.id,
      });
    });
  });

  describe('o mesmo 404 para tudo que não pode baixar', () => {
    it.each([
      ['sem cabeçalho', undefined],
      ['Bearer vazio', 'Bearer '],
      ['token mal formado', 'Bearer abc'],
      ['outro esquema', 'Basic dXNlcjpwYXNz'],
    ])('%s', async (_, authorization) => {
      const t = setup();
      await seed(t);

      const res = await t.download(authorization);

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    });

    it('token errado (bem formado, de nenhum pedido)', async () => {
      const t = setup();
      await seed(t);

      const res = await t.download(`Bearer ${generateToken()}`);

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
    });

    it.each(['draft', 'awaiting_payment'] as const)(
      'antes do pagamento (%s): 404 e nada gerado',
      async (status) => {
        const t = setup();
        const { token, order } = await seed(t, { status });

        const res = await t.download(`Bearer ${token}`);

        expect(res.status).toBe(404);
        expect(await res.json()).toEqual(NOT_FOUND);
        expect(t.files.putCalls).toEqual([]);
        expect((await t.orders.findById(order.id))?.status).toBe(status);
      },
    );

    it('expired (já limpo): 404', async () => {
      const t = setup();
      const { token } = await seed(t, { status: 'expired', formData: null, email: null });

      expect((await t.download(`Bearer ${token}`)).status).toBe(404);
    });

    it('delivered vencido (30 dias) mas o cron ainda não limpou: 404, sem ler o storage', async () => {
      const t = setup();
      await t.files.put('pdf/velho', new Uint8Array([1]), 'application/pdf');
      const { token } = await seed(t, { status: 'delivered', pdfKey: 'pdf/velho' });
      t.clock.advance(RETENTION_DAYS * DAY_MS);
      const get = vi.spyOn(t.files, 'get');

      const res = await t.download(`Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(NOT_FOUND);
      expect(get).not.toHaveBeenCalled();
    });

    it('paid um dia antes de vencer ainda baixa (o prazo de 48 h não vale para pago)', async () => {
      const t = setup();
      const { token } = await seed(t);
      t.clock.advance(Math.max(RETENTION_DAYS * DAY_MS - DAY_MS, UNPAID_RETENTION_HOURS * HOUR_MS));

      expect((await t.download(`Bearer ${token}`)).status).toBe(200);
    });

    it('as respostas 404 são idênticas (corpo e cabeçalhos relevantes)', async () => {
      const t = setup();
      const { token: draft } = await seed(t, { status: 'draft' });
      const semToken = await t.download();
      const errado = await t.download(`Bearer ${generateToken()}`);
      const naoPago = await t.download(`Bearer ${draft}`);

      const resumo = async (r: Response) => [
        r.status,
        await r.text(),
        r.headers.get('content-type'),
        r.headers.get('cache-control'),
      ];
      const [a, b, c] = await Promise.all([semToken, errado, naoPago].map(resumo));
      expect(b).toEqual(a);
      expect(c).toEqual(a);
    });
  });

  describe('entrega falha no download', () => {
    it('storage fora: 503 delivery_pending + Retry-After, continua paid; a tentativa seguinte entrega', async () => {
      const t = setup();
      const { token, order } = await seed(t);
      t.files.failOnPut = new TypeError('R2 fora');

      const res = await t.download(`Bearer ${token}`);

      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'delivery_pending' });
      expect(res.headers.get('retry-after')).toBe(String(DOWNLOAD_RETRY_AFTER_SECONDS));
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect((await t.orders.findById(order.id))?.status).toBe('paid');
      expect(logLines()).toContainEqual({
        level: 'error',
        event: 'delivery.failed',
        order_id: order.id,
        stage: 'storage',
        error: 'TypeError',
      });

      t.files.failOnPut = null;
      const retry = await t.download(`Bearer ${token}`);
      expect(retry.status).toBe(200);
      expect((await t.orders.findById(order.id))?.status).toBe('delivered');
    });

    it('geração falha (dado antigo que a versão não aceita): 500 delivery_failed, log só com o nome do erro', async () => {
      const t = setup();
      const { token, order } = await seed(t, {
        formData: reciboFormData({ payerDocument: 'Zzqinvalido' }),
      });

      const res = await t.download(`Bearer ${token}`);

      // Permanente: código próprio (a tela indica o suporte), sem Retry-After.
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'delivery_failed' });
      expect(res.headers.get('retry-after')).toBeNull();
      expect((await t.orders.findById(order.id))?.status).toBe('paid');
      expect(logLines()).toContainEqual({
        level: 'error',
        event: 'delivery.failed',
        order_id: order.id,
        stage: 'generate',
        error: 'ZodError',
      });
      expect(allLogText()).not.toContain('Zzqinvalido');
      for (const marcador of MARCADORES_PESSOAIS) expect(allLogText()).not.toContain(marcador);
      expect(allLogText()).not.toContain(token);
    });
  });

  it('delivered mas o objeto sumiu do storage: 500 + log error, sem detalhes', async () => {
    const t = setup();
    const { token, order } = await seed(t, { status: 'delivered', pdfKey: 'pdf/sumiu' });

    const res = await t.download(`Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'download.file_missing',
      order_id: order.id,
    });
  });

  it('sucesso não loga token, chave do PDF nem dados do formulário', async () => {
    const t = setup();
    const { token } = await seed(t);

    await t.download(`Bearer ${token}`);

    const text = allLogText();
    expect(text).not.toContain(token);
    expect(text).not.toContain('pdf/');
    for (const marcador of MARCADORES_PESSOAIS) expect(text).not.toContain(marcador);
    expect(text).not.toContain('zzq.ficticio');
  });
});

describe('GET /api/orders/current/download: limite exato do prazo (relógio falso)', () => {
  it.each(['paid', 'delivered'] as const)(
    '%s: 1 ms antes de expires_at baixa; exatamente em expires_at é 404',
    async (status) => {
      const t = setup();
      await t.files.put('pdf/limite', new Uint8Array([0x25, 0x50]), 'application/pdf');
      const { token, order } = await seed(t, {
        status,
        pdfKey: status === 'delivered' ? 'pdf/limite' : null,
      });

      t.clock.set(new Date(order.expiresAt.getTime() - 1));
      const antes = await t.download(`Bearer ${token}`);
      t.clock.set(order.expiresAt);
      const noLimite = await t.download(`Bearer ${token}`);

      expect(antes.status).toBe(200);
      expect(noLimite.status).toBe(404);
      expect(await noLimite.json()).toEqual(NOT_FOUND);
    },
  );
});

describe('GET /api/orders/current/download: todo caso negado é indistinguível', () => {
  type Caso = (t: ReturnType<typeof setup>) => Promise<string | undefined>;
  const casos: [string, Caso][] = [
    ['sem Authorization', async () => undefined],
    ['token errado', async () => `Bearer ${generateToken()}`],
    ['draft', async (t) => `Bearer ${(await seed(t, { status: 'draft' })).token}`],
    [
      'awaiting_payment',
      async (t) => `Bearer ${(await seed(t, { status: 'awaiting_payment' })).token}`,
    ],
    [
      'delivered vencido (cron ainda não rodou)',
      async (t) => {
        const { token, order } = await seed(t, { status: 'delivered', pdfKey: 'pdf/x' });
        t.clock.set(order.expiresAt);
        return `Bearer ${token}`;
      },
    ],
    [
      'apagado pelo cron (expired, sem dados)',
      async (t) =>
        `Bearer ${(await seed(t, { status: 'expired', formData: null, email: null })).token}`,
    ],
    [
      'paid sem dados (apagamento em andamento)',
      async (t) => `Bearer ${(await seed(t, { formData: null, email: null })).token}`,
    ],
  ];

  async function resumo(res: Response) {
    return {
      status: res.status,
      body: await res.text(),
      headers: Object.fromEntries([...res.headers.entries()].filter(([name]) => name !== 'date')),
    };
  }

  it.each(casos)(
    '%s: o mesmo 404 (status, corpo e cabeçalhos) e nada gravado',
    async (_, preparar) => {
      const referencia = setup();
      const esperado = await resumo(await referencia.download());
      const t = setup();
      const authorization = await preparar(t);

      const res = await t.download(authorization);

      expect(await resumo(res)).toEqual(esperado);
      expect(esperado.status).toBe(404);
      expect(JSON.parse(esperado.body)).toEqual(NOT_FOUND);
      expect(t.files.putCalls).toEqual([]);
    },
  );
});

describe('GET /api/orders/current/download: erros nossos sem detalhes', () => {
  it('delivered sem pdf_key no banco: 500 internal_error e log download.file_missing', async () => {
    const t = setup();
    const { token, order } = await seed(t, { status: 'delivered', pdfKey: null });

    const res = await t.download(`Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'internal_error' });
    expect(t.files.putCalls).toEqual([]);
    expect(logLines()).toContainEqual({
      level: 'error',
      event: 'download.file_missing',
      order_id: order.id,
    });
  });

  it('storage lança na leitura: 500 genérico, sem mensagem nem chave na resposta ou no log', async () => {
    const t = setup();
    const { token } = await seed(t, { status: 'delivered', pdfKey: 'pdf/segredo' });
    vi.spyOn(t.files, 'get').mockRejectedValue(new Error('R2 pdf/segredo Zzqpagador'));

    const res = await t.download(`Bearer ${token}`);

    const body = await res.text();
    expect(res.status).toBe(500);
    expect(JSON.parse(body)).toEqual({ error: 'internal_error' });
    expect(body + allLogText()).not.toContain('pdf/segredo');
    expect(allLogText()).not.toContain('Zzqpagador');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('banco falha no markDelivered durante o download: 503 delivery_pending, sem órfão, continua paid', async () => {
    const t = setup();
    const { token, order } = await seed(t);
    vi.spyOn(t.orders, 'markDelivered').mockRejectedValueOnce(new Error('D1 fora'));

    const res = await t.download(`Bearer ${token}`);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'delivery_pending' });
    expect(t.files.keys()).toEqual([]);
    expect((await t.orders.findById(order.id))?.status).toBe('paid');
    expect((await t.download(`Bearer ${token}`)).status).toBe(200);
  });
});

describe('GET /api/orders/current/download: nome do arquivo', () => {
  it('todo documento registrado vira um nome de arquivo seguro (só o slug, sem aspas nem barras)', () => {
    for (const template of templates.list()) {
      const filename = `${template.meta.id}.pdf`;
      expect(filename).toMatch(/^[a-z0-9-]{1,64}\.pdf$/);
      expect(filenameFromDisposition(`attachment; filename="${filename}"`)).toBe(filename);
    }
  });
});
