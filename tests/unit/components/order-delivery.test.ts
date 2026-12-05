/**
 * Entrega na página /pedido num navegador FALSO (o projeto não tem jsdom): espera do PDF
 * ("Preparando...") e o botão "Baixar PDF" (fetch com Bearer → blob → link temporário).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  availableUntilText,
  DELIVERY_POLL_INTERVAL_MS,
  downloadFailure,
  emailNoticeText,
  MAX_DOWNLOAD_FAILURES,
  SUPPORT_CONTACT,
  SUPPORT_MESSAGE,
  filenameFromDisposition,
  MAX_DELIVERY_POLLS,
} from '../../../src/components/order/download';
import { initOrderPage } from '../../../src/components/order/order-page';
import { generateToken } from '../../../src/domain/token';

class FakeElement {
  hidden = false;
  textContent = '';
  focused = false;
  private readonly listeners = new Map<string, () => void>();
  private readonly heading: FakeElement | null;

  constructor(withHeading = false) {
    this.heading = withHeading ? new FakeElement() : null;
  }
  querySelector(selector: string) {
    return selector === 'h1' ? this.heading : null;
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }
  click() {
    this.listeners.get('click')?.();
  }
  focus() {
    this.focused = true;
  }
  setAttribute() {}
  removeAttribute() {}
}
class FakeButton extends FakeElement {
  disabled = false;
}
class FakeAnchor extends FakeElement {
  href = '';
  download = '';
  rel = '';
  clicks = 0;
  removed = false;
  override click() {
    this.clicks++;
  }
  remove() {
    this.removed = true;
  }
}

const VIEWS = [
  'loading',
  'not-found',
  'error',
  'content',
  'checkout',
  'pix',
  'preparing',
  'ready',
] as const;
const AGORA = new Date('2026-12-04T15:00:00.000Z');
const EXPIRA = '2027-01-03T15:00:00.000Z';
const BLOB_URL = 'blob:https://docgen.test/uuid-ficticio';
const SUMMARY = {
  status: 'delivered',
  templateId: 'recibo',
  templateVersion: 1,
  priceCents: 990,
  expiresAt: EXPIRA,
};

function buildPage() {
  const els: Record<string, FakeElement> = {
    ...Object.fromEntries(VIEWS.map((name) => [name, new FakeElement(true)])),
    download: new FakeButton(),
    'download-status': new FakeElement(),
    'download-error': new FakeElement(),
    'download-deadline': new FakeElement(),
    'ready-email-notice': new FakeElement(),
    'preparing-email-notice': new FakeElement(),
    'preparing-actions': new FakeElement(),
    'preparing-download': new FakeButton(),
    'preparing-download-error': new FakeElement(),
  };
  const root = {
    dataset: { templates: '{}', turnstileSiteKey: 'x' },
    querySelector: (selector: string) =>
      els[/^\[data-el="([^"]+)"\]$/.exec(selector)?.[1] ?? ''] ?? null,
  };
  const visible = () => VIEWS.filter((name) => !els[name]?.hidden);
  return { els, root: root as unknown as HTMLElement, visible };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pdf = (filename = 'recibo.pdf') =>
  new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="${filename}"`,
    },
  });

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;

let token: string;

function installBrowser(routes: Record<string, Route>) {
  const fetchFake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes[String(input)];
    if (!route) throw new TypeError(`sem rota para ${String(input)}`);
    return route(init);
  });
  const doc = { hidden: false, listeners: [] as (() => void)[] };
  const anchors: FakeAnchor[] = [];
  const appended: unknown[] = [];
  vi.stubGlobal('window', {
    location: { hash: `#${token}`, pathname: '/pedido' },
    addEventListener: () => {},
  });
  vi.stubGlobal('history', { replaceState: vi.fn() });
  vi.stubGlobal('fetch', fetchFake);
  vi.stubGlobal('document', {
    get hidden() {
      return doc.hidden;
    },
    addEventListener: (_type: string, listener: () => void) => doc.listeners.push(listener),
    createElement: (tag: string) => {
      expect(tag).toBe('a');
      const a = new FakeAnchor();
      anchors.push(a);
      return a;
    },
    body: { appendChild: (node: unknown) => appended.push(node) },
  });
  vi.stubGlobal('HTMLAnchorElement', FakeAnchor);
  vi.stubGlobal('HTMLButtonElement', FakeButton);
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue(BLOB_URL);
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const setHidden = (hidden: boolean) => {
    doc.hidden = hidden;
    for (const listener of doc.listeners) listener();
  };
  return { fetchFake, anchors, appended, createObjectURL, revokeObjectURL, setHidden };
}

async function settle() {
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

async function open(routes: Record<string, Route>) {
  const browser = installBrowser(routes);
  const page = buildPage();
  initOrderPage(page.root);
  await settle();
  return { ...browser, ...page };
}

function calls(fetchFake: ReturnType<typeof installBrowser>['fetchFake'], url: string) {
  return fetchFake.mock.calls.filter(([u]) => String(u) === url);
}

beforeEach(() => {
  token = generateToken();
  vi.useFakeTimers({ now: AGORA });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('/pedido: tela "Seu documento está pronto."', () => {
  it('delivered: mostra a tela de download com o prazo real do pedido', async () => {
    const page = await open({ '/api/orders/current': () => json(SUMMARY) });

    expect(page.visible()).toEqual(['ready']);
    expect(page.els.ready?.querySelector('h1')?.focused).toBe(true);
    expect(page.els['download-deadline']?.textContent).toBe(availableUntilText(new Date(EXPIRA)));
    expect(page.els['download-deadline']?.textContent).toContain('/01/2027');
    // Aberto pelo link: a aba não conhece o e-mail e não afirma que mandou nada.
    expect(page.els['ready-email-notice']?.textContent).toBe(emailNoticeText(null));
  });

  it('"Baixar PDF": fetch com Bearer, sem token na URL, e salva por link temporário blob:', async () => {
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => pdf(),
    });

    page.els.download?.click();
    await settle();

    const [[url, init]] = calls(page.fetchFake, '/api/orders/current/download');
    expect(String(url)).not.toContain(token);
    expect(init?.headers).toEqual({ authorization: `Bearer ${token}` });
    expect(init?.cache).toBe('no-store');
    expect(page.createObjectURL).toHaveBeenCalledOnce();
    const [anchor] = page.anchors;
    expect(anchor?.href).toBe(BLOB_URL);
    expect(anchor?.download).toBe('recibo.pdf');
    expect(anchor?.clicks).toBe(1);
    expect(anchor?.removed).toBe(true);
    expect(page.els['download-status']?.textContent).toContain('Download iniciado');
    expect((page.els.download as FakeButton).disabled).toBe(false);

    // O blob: é liberado depois de um tempo, não na hora (o navegador ainda lê o arquivo).
    expect(page.revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.revokeObjectURL).toHaveBeenCalledWith(BLOB_URL);
  });

  it('enquanto baixa, o botão fica desabilitado e um segundo clique não dispara outra chamada', async () => {
    let responder: (r: Response) => void = () => {};
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => new Promise<Response>((r) => (responder = r)),
    });

    page.els.download?.click();
    await settle();
    page.els.download?.click();
    await settle();

    expect((page.els.download as FakeButton).disabled).toBe(true);
    expect(page.els.download?.textContent).toBe('Baixando...');
    expect(calls(page.fetchFake, '/api/orders/current/download')).toHaveLength(1);
    responder(pdf());
    await settle();
    expect(page.els.download?.textContent).toBe('Baixar PDF');
  });

  it('503 (ainda preparando): mensagem para tentar de novo, continua na tela', async () => {
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => json({ error: 'delivery_pending' }, 503),
    });

    page.els.download?.click();
    await settle();

    expect(page.visible()).toEqual(['ready']);
    expect(page.els['download-error']?.textContent).toContain('preparando');
    expect(page.anchors).toEqual([]);
  });

  it('404 (venceu ou sumiu): "não encontrado"', async () => {
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => json({ error: 'not_found' }, 404),
    });

    page.els.download?.click();
    await settle();

    expect(page.visible()).toEqual(['not-found']);
  });

  it('500 delivery_failed (geração falhou): mensagem com o contato do suporte', async () => {
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => json({ error: 'delivery_failed' }, 500),
    });

    page.els.download?.click();
    await settle();

    expect(page.els['download-error']?.textContent).toBe(SUPPORT_MESSAGE);
    expect(page.els['download-error']?.textContent).toContain(SUPPORT_CONTACT);
  });

  it('3 falhas passageiras seguidas: a terceira já indica o suporte', async () => {
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => json({ error: 'delivery_pending' }, 503),
    });

    for (let i = 1; i <= MAX_DOWNLOAD_FAILURES; i++) {
      page.els.download?.click();
      await settle();
      if (i < MAX_DOWNLOAD_FAILURES) {
        expect(page.els['download-error']?.textContent).toContain('preparando');
      }
    }

    expect(page.els['download-error']?.textContent).toBe(SUPPORT_MESSAGE);
  });

  it('um download que dá certo zera a contagem de falhas', async () => {
    let falhar = true;
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () =>
        falhar ? json({ error: 'delivery_pending' }, 503) : pdf(),
    });
    for (let i = 1; i < MAX_DOWNLOAD_FAILURES; i++) {
      page.els.download?.click();
      await settle();
    }
    falhar = false;
    page.els.download?.click();
    await settle();
    falhar = true;

    page.els.download?.click();
    await settle();

    expect(page.els['download-error']?.textContent).toContain('preparando');
  });

  it('rede caiu: mensagem de conexão', async () => {
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => Promise.reject(new TypeError('Failed to fetch')),
    });

    page.els.download?.click();
    await settle();

    expect(page.els['download-error']?.textContent).toContain('conexão');
  });
});

describe('/pedido: "Preparando o seu documento..." (paid sem PDF)', () => {
  it('consulta a cada 3 s e vai para "pronto" quando vira delivered', async () => {
    let status = 'paid';
    const page = await open({ '/api/orders/current': () => json({ ...SUMMARY, status }) });

    expect(page.visible()).toEqual(['preparing']);
    const antes = calls(page.fetchFake, '/api/orders/current').length;
    await vi.advanceTimersByTimeAsync(DELIVERY_POLL_INTERVAL_MS);
    await settle();
    expect(calls(page.fetchFake, '/api/orders/current').length).toBe(antes + 1);

    status = 'delivered';
    await vi.advanceTimersByTimeAsync(DELIVERY_POLL_INTERVAL_MS);
    await settle();

    expect(page.visible()).toEqual(['ready']);
    expect(page.els.ready?.querySelector('h1')?.focused).toBe(true);
    const depois = calls(page.fetchFake, '/api/orders/current').length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(page.fetchFake, '/api/orders/current').length).toBe(depois);
  });

  it('no teto de consultas (~30 s) continua em "Preparando" e mostra ali o botão', async () => {
    const page = await open({ '/api/orders/current': () => json({ ...SUMMARY, status: 'paid' }) });
    expect(page.els['preparing-actions']?.hidden).toBe(true);

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await settle();

    // "Pronto" só com delivered: aqui o pedido ainda está paid.
    expect(page.visible()).toEqual(['preparing']);
    expect(page.els['preparing-actions']?.hidden).toBe(false);
    expect(MAX_DELIVERY_POLLS * DELIVERY_POLL_INTERVAL_MS).toBeLessThanOrEqual(30_000);
    // 1 carga da página + MAX_DELIVERY_POLLS consultas da espera.
    expect(calls(page.fetchFake, '/api/orders/current')).toHaveLength(1 + MAX_DELIVERY_POLLS);
  });

  it('o botão de "Preparando" baixa (a API gera) e só então a tela vira "pronto"', async () => {
    const page = await open({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'paid' }),
      '/api/orders/current/download': () => pdf(),
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await settle();

    page.els['preparing-download']?.click();
    await settle();

    expect(page.anchors).toHaveLength(1);
    expect(page.visible()).toEqual(['ready']);
    expect(page.els['download-status']?.textContent).toContain('Download iniciado');
  });

  it('o botão de "Preparando" com 503: continua em "Preparando" com a mensagem', async () => {
    const page = await open({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'paid' }),
      '/api/orders/current/download': () => json({ error: 'delivery_pending' }, 503),
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await settle();

    page.els['preparing-download']?.click();
    await settle();

    expect(page.visible()).toEqual(['preparing']);
    expect(page.els['preparing-download-error']?.textContent).toContain('preparando');
  });

  it('aba oculta: para de consultar; ao voltar, confere na hora', async () => {
    const page = await open({ '/api/orders/current': () => json({ ...SUMMARY, status: 'paid' }) });
    page.setHidden(true);
    await settle();
    const antes = calls(page.fetchFake, '/api/orders/current').length;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls(page.fetchFake, '/api/orders/current').length).toBe(antes);

    page.setHidden(false);
    await settle();
    expect(calls(page.fetchFake, '/api/orders/current').length).toBe(antes + 1);
  });

  it('pedido sumiu durante a espera (404): "não encontrado"', async () => {
    let primeira = true;
    const page = await open({
      '/api/orders/current': () => {
        if (primeira) {
          primeira = false;
          return json({ ...SUMMARY, status: 'paid' });
        }
        return json({ error: 'not_found' }, 404);
      },
    });

    expect(page.visible()).toEqual(['not-found']);
  });
});

describe('download: partes puras', () => {
  it.each([
    ['attachment; filename="recibo.pdf"', 'recibo.pdf'],
    ['attachment; filename="contrato-de-aluguel.pdf"', 'contrato-de-aluguel.pdf'],
    [null, 'documento.pdf'],
    ['attachment', 'documento.pdf'],
    ['attachment; filename="../../etc.pdf"', 'documento.pdf'],
    ['attachment; filename="Zzq Nome.pdf"', 'documento.pdf'],
    ['attachment; filename="recibo.exe"', 'documento.pdf'],
  ])('filenameFromDisposition(%s) → %s', (header, expected) => {
    expect(filenameFromDisposition(header)).toBe(expected);
  });

  it('availableUntilText usa a data real; sem data, texto genérico', () => {
    expect(availableUntilText(new Date(EXPIRA))).toMatch(/até \d{2}\/01\/2027 às \d{2}:\d{2}/);
    expect(availableUntilText(null)).toContain('30 dias');
  });

  it('downloadFailure', () => {
    expect(downloadFailure(404)).toEqual({ kind: 'not_found' });
    expect(downloadFailure(503)).toMatchObject({ kind: 'retry' });
    expect(downloadFailure(null)).toMatchObject({ kind: 'retry' });
    expect(downloadFailure(500)).toMatchObject({ kind: 'retry' });
    expect(downloadFailure(500, 'delivery_failed')).toEqual({
      kind: 'support',
      message: SUPPORT_MESSAGE,
    });
    expect(downloadFailure(503, 'delivery_pending', MAX_DOWNLOAD_FAILURES)).toMatchObject({
      kind: 'support',
    });
    // 404 nunca vira suporte: o pedido não existe mais para este token.
    expect(downloadFailure(404, null, 99)).toEqual({ kind: 'not_found' });
  });
});

describe('/pedido: o token não vaza na entrega', () => {
  it('nenhuma linha de console, nenhum link com o token', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const page = await open({
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/download': () => pdf(),
    });

    page.els.download?.click();
    await settle();

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(page.anchors.map((a) => a.href).join(' ')).not.toContain(token);
  });
});

describe('emailNoticeText', () => {
  it('com o e-mail desta aba: cita o endereço, o spam e pede para baixar agora', () => {
    const text = emailNoticeText('zzq.ficticio@example.com');

    expect(text).toContain('Também mandamos este link para zzq.ficticio@example.com.');
    expect(text).toContain('confira o spam');
    expect(text).toContain('Baixe o PDF agora');
  });

  it('sem e-mail conhecido: não cita envio nenhum, só pede para baixar agora', () => {
    const text = emailNoticeText(null);

    expect(text).not.toContain('mandamos');
    expect(text).not.toContain('@');
    expect(text).toContain('Baixe o PDF agora');
  });
});
