/**
 * Página /pedido num navegador FALSO (o projeto não tem jsdom): só o que o script usa
 * — `window.location`, `history`, `fetch`, `URL.createObjectURL` e elementos com
 * `hidden`/`textContent`/`href`/`src`. Foco: o token sai da barra, vai só no
 * cabeçalho Authorization e não aparece em URL, tela nem console.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
}

class FakeAnchor extends FakeElement {
  href = '';
}

class FakeIframe extends FakeElement {
  src = '';
}

const SECTIONS = ['loading', 'not-found', 'error', 'content'] as const;
const PATHNAME = '/pedido';

function buildPage() {
  const els = {
    ...Object.fromEntries(SECTIONS.map((name) => [name, new FakeElement(true)])),
    'doc-name': new FakeElement(),
    price: new FakeElement(),
    fix: new FakeAnchor(),
    retry: new FakeElement(),
    'preview-status': new FakeElement(),
    'preview-frame': new FakeIframe(),
    'preview-open': new FakeAnchor(),
  } as Record<string, FakeElement>;
  const root = {
    dataset: {
      templates: JSON.stringify({ recibo: { name: 'Recibo de pagamento', path: '/recibo' } }),
    },
    querySelector: (selector: string) =>
      els[/^\[data-el="([^"]+)"\]$/.exec(selector)?.[1] ?? ''] ?? null,
  };
  const visible = () => SECTIONS.filter((name) => !els[name]?.hidden);
  return { els, root: root as unknown as HTMLElement, visible };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pdf = () =>
  new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
    headers: { 'content-type': 'application/pdf' },
  });
const SUMMARY = { status: 'draft', templateId: 'recibo', templateVersion: 1, priceCents: 990 };

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;

function installBrowser(hash: string, routes: Record<string, Route>) {
  const replaceState = vi.fn();
  const fetchFake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes[String(input)];
    if (!route) throw new TypeError(`sem rota para ${String(input)}`);
    return route(init);
  });
  vi.stubGlobal('window', { location: { hash, pathname: PATHNAME } });
  vi.stubGlobal('history', { replaceState });
  vi.stubGlobal('fetch', fetchFake);
  vi.stubGlobal('HTMLAnchorElement', FakeAnchor);
  vi.stubGlobal('HTMLIFrameElement', FakeIframe);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://docgen.test/uuid-ficticio');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  return { replaceState, fetchFake };
}

const consoleSpies = () =>
  (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );

let token: string;
beforeEach(() => {
  token = generateToken();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('/pedido: token do fragmento', () => {
  it('tira o token da barra com replaceState antes de qualquer chamada à API', async () => {
    const { replaceState, fetchFake } = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
    });
    const { root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['content']));

    expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', PATHNAME);
    expect(replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      fetchFake.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('manda o token só no cabeçalho Authorization (nunca na URL), sem cache', async () => {
    const { fetchFake } = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
    });

    initOrderPage(buildPage().root);
    await vi.waitFor(() => expect(fetchFake).toHaveBeenCalledTimes(2));

    for (const [url, init] of fetchFake.mock.calls) {
      expect(String(url)).not.toContain(token);
      expect(init?.headers).toEqual({ authorization: `Bearer ${token}` });
      expect(init?.cache).toBe('no-store');
    }
  });

  it.each([
    ['token curto', '#abc'],
    ['token com lixo no fim', `#${'A'.repeat(43)}&utm=x`],
    ['%-encoding', `#${'%41'.repeat(43)}`],
  ])('%s: limpa a barra, não chama a API e mostra "não encontrado"', async (_, hash) => {
    const { replaceState, fetchFake } = installBrowser(hash, {});
    const { root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['not-found']));

    expect(replaceState).toHaveBeenCalledOnce();
    expect(fetchFake).not.toHaveBeenCalled();
  });

  it('sem fragmento: não mexe no histórico e mostra "não encontrado"', async () => {
    const { replaceState, fetchFake } = installBrowser('', {});
    const { root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['not-found']));

    expect(replaceState).not.toHaveBeenCalled();
    expect(fetchFake).not.toHaveBeenCalled();
  });
});

describe('/pedido: resposta do resumo → tela', () => {
  it('200: mostra nome do documento, preço e o link "corrigir" para a página dele', async () => {
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
    });
    const { els, root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['content']));

    expect(els['doc-name']?.textContent).toBe('Recibo de pagamento');
    expect(els.price?.textContent).toBe('R$ 9,90');
    expect((els.fix as FakeAnchor).href).toBe('/recibo');
  });

  it.each([
    ['404', () => json({ error: 'not_found' }, 404)],
    ['pedido expirado', () => json({ ...SUMMARY, status: 'expired' })],
  ])('%s → "não encontrado"', async (_, route) => {
    installBrowser(`#${token}`, { '/api/orders/current': route });
    const { root, visible } = buildPage();

    initOrderPage(root);

    await vi.waitFor(() => expect(visible()).toEqual(['not-found']));
  });

  it.each([
    ['500', () => json({ error: 'internal_error' }, 500)],
    ['200 sem JSON', () => new Response('<html>', { status: 200 })],
    ['200 fora do formato', () => json({ status: 'draft' })],
    [
      'erro de rede',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('%s → tela de erro com "tentar de novo"', async (_, route) => {
    installBrowser(`#${token}`, { '/api/orders/current': route });
    const { root, visible } = buildPage();

    initOrderPage(root);

    await vi.waitFor(() => expect(visible()).toEqual(['error']));
  });

  it('"tentar de novo" repete a consulta com o mesmo token guardado em memória', async () => {
    let calls = 0;
    const { fetchFake } = installBrowser(`#${token}`, {
      '/api/orders/current': () => {
        calls++;
        if (calls === 1) throw new TypeError('Failed to fetch');
        return json(SUMMARY);
      },
      '/api/orders/current/preview': () => pdf(),
    });
    const { els, root, visible } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['error']));

    els.retry?.click();

    await vi.waitFor(() => expect(visible()).toEqual(['content']));
    expect(fetchFake.mock.calls[1]?.[1]?.headers).toEqual({ authorization: `Bearer ${token}` });
  });

  it('templateId desconhecido: nome genérico e "corrigir" volta para o início', async () => {
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json({ ...SUMMARY, templateId: 'nao-existe' }),
      '/api/orders/current/preview': () => pdf(),
    });
    const { els, root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['content']));

    expect(els['doc-name']?.textContent).toBe('Documento');
    expect((els.fix as FakeAnchor).href).toBe('/');
  });
});

describe('/pedido: prévia', () => {
  it('PDF vira blob: local no iframe e no link "abrir"', async () => {
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
    });
    const { els, root } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect((els['preview-frame'] as FakeIframe).src).not.toBe(''));

    expect((els['preview-frame'] as FakeIframe).src).toMatch(/^blob:/);
    expect((els['preview-open'] as FakeAnchor).href).toMatch(/^blob:/);
    expect(els['preview-status']?.textContent).toBe('');
  });

  it.each([
    ['500', () => json({ error: 'preview_failed' }, 500)],
    [
      'erro de rede',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('falha (%s): o resumo continua na tela, com aviso da prévia', async (_, route) => {
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': route,
    });
    const { els, root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(els['preview-status']?.textContent).not.toBe(''));

    expect(visible()).toEqual(['content']);
    expect(els['preview-status']?.textContent).toContain('prévia');
    expect((els['preview-frame'] as FakeIframe).src).toBe('');
  });
});

describe('/pedido: o token não vaza', () => {
  it.each([
    ['sucesso', () => json(SUMMARY)],
    ['404', () => json({ error: 'not_found' }, 404)],
    ['500', () => json({ error: 'internal_error' }, 500)],
    [
      'erro de rede com o token na mensagem',
      () => {
        throw new TypeError(`falha ${token}`);
      },
    ],
  ])('%s: nada no console, nos textos nem nos links da tela', async (_, route) => {
    const spies = consoleSpies();
    installBrowser(`#${token}`, {
      '/api/orders/current': route,
      '/api/orders/current/preview': () => pdf(),
    });
    const { els, root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).not.toEqual(['loading']));

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    for (const el of Object.values(els)) {
      expect(JSON.stringify(el)).not.toContain(token);
    }
  });
});
