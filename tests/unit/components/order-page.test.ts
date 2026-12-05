/**
 * Página /pedido num navegador FALSO (o projeto não tem jsdom): só o que o script usa
 * — `window.location`, `history`, `fetch`, `URL.createObjectURL` e elementos com
 * `hidden`/`textContent`/`href`/`src`. Foco: o token sai da barra, vai só no
 * cabeçalho Authorization e não aparece em URL, tela nem console.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HANDOFF_KEY } from '../../../src/components/form/handoff';
import { initOrderPage } from '../../../src/components/order/order-page';
import { generateToken } from '../../../src/domain/token';

class FakeElement {
  hidden = false;
  textContent = '';
  focused = false;
  className = '';
  children: unknown[] = [];
  private readonly listeners = new Map<string, (event: unknown) => void>();
  private readonly heading: FakeElement | null;

  constructor(withHeading = false) {
    this.heading = withHeading ? new FakeElement() : null;
  }

  querySelector(selector: string) {
    return selector === 'h1' ? this.heading : null;
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, listener);
  }

  /** Clique com o botão principal, sem modificador (o que navega na mesma aba). */
  click(event: Partial<ClickLike> = {}) {
    this.listeners.get('click')?.({ ...PLAIN_CLICK, ...event });
  }

  focus() {
    this.focused = true;
  }

  replaceChildren(...nodes: unknown[]) {
    this.children = nodes;
  }

  appendChild(node: unknown) {
    this.children.push(node);
    return node;
  }
}

interface ClickLike {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}
const PLAIN_CLICK: ClickLike = {
  button: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
};

class FakeAnchor extends FakeElement {
  href = '';
}

class FakeIframe extends FakeElement {
  src = '';
}

const SECTIONS = ['loading', 'not-found', 'error', 'content'] as const;
const PATHNAME = '/pedido';

function buildPage(templates = { recibo: { name: 'Recibo de pagamento', path: '/recibo' } }) {
  const els = {
    ...Object.fromEntries(SECTIONS.map((name) => [name, new FakeElement(true)])),
    'doc-name': new FakeElement(),
    price: new FakeElement(),
    fix: new FakeAnchor(),
    pay: new FakeElement(),
    'fix-notice': new FakeElement(),
    retry: new FakeElement(),
    'preview-status': new FakeElement(),
    'preview-frame': new FakeIframe(),
    'preview-open': new FakeAnchor(),
    'review-status': new FakeElement(),
    'review-list': new FakeElement(),
  } as Record<string, FakeElement>;
  const root = {
    dataset: {
      templates: JSON.stringify(templates),
    },
    querySelector: (selector: string) =>
      els[/^\[data-el="([^"]+)"\]$/.exec(selector)?.[1] ?? ''] ?? null,
  };
  // Como no HTML: os dois começam escondidos.
  for (const id of ['fix', 'fix-notice']) els[id]!.hidden = true;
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
/* Dados fictícios. */
const REVIEW = {
  templateId: 'recibo',
  sections: [
    { label: 'Quem pagou', items: [{ label: 'Nome de quem pagou', value: 'Fulano Ficticio' }] },
  ],
  values: { payerName: 'Fulano Ficticio', amount: 150_000 },
};

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;

const NOW = Date.parse('2026-12-05T12:00:00.000Z');

function installBrowser(
  hash: string,
  routes: Record<string, Route>,
  initialStorage: Record<string, string> = {},
) {
  const replaceState = vi.fn();
  const fetchFake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes[String(input)];
    if (!route) throw new TypeError(`sem rota para ${String(input)}`);
    return route(init);
  });
  const sessionStorage = new Map<string, string>(Object.entries(initialStorage));
  const windowListeners = new Map<string, (event: { persisted: boolean }) => void>();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  vi.stubGlobal('window', {
    location: { hash, pathname: PATHNAME },
    addEventListener: (type: string, listener: (event: { persisted: boolean }) => void) =>
      windowListeners.set(type, listener),
    sessionStorage: {
      getItem: (k: string) => sessionStorage.get(k) ?? null,
      setItem: (k: string, v: string) => sessionStorage.set(k, v),
      removeItem: (k: string) => sessionStorage.delete(k),
    },
  });
  vi.stubGlobal('document', { createElement: () => new FakeElement() });
  vi.stubGlobal('history', { replaceState });
  vi.stubGlobal('fetch', fetchFake);
  vi.stubGlobal('HTMLAnchorElement', FakeAnchor);
  vi.stubGlobal('HTMLIFrameElement', FakeIframe);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://docgen.test/uuid-ficticio');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  /** Simula o `pageshow` (persisted = voltou do bfcache). */
  const pageshow = (persisted: boolean) => windowListeners.get('pageshow')?.({ persisted });
  return { replaceState, fetchFake, sessionStorage, pageshow };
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
      '/api/orders/current/data': () => json(REVIEW),
    });

    initOrderPage(buildPage().root);
    await vi.waitFor(() => expect(fetchFake).toHaveBeenCalledTimes(3));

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

  it('templateId desconhecido: nome genérico e sem "Corrigir dados"', async () => {
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json({ ...SUMMARY, templateId: 'nao-existe' }),
      '/api/orders/current/preview': () => pdf(),
    });
    const { els, root, visible } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['content']));

    expect(els['doc-name']?.textContent).toBe('Documento');
    expect(els.fix?.hidden).toBe(true);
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

describe('/pedido: "Confira seus dados" e "Corrigir dados"', () => {
  it('draft: desenha as seções na lista e mostra "Corrigir dados"', async () => {
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => json(REVIEW),
    });
    const { els, root } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(els['review-list']?.children).toHaveLength(1));

    expect(els['review-status']?.textContent).toBe('');
    expect(els.fix?.hidden).toBe(false);
  });

  it('awaiting_payment: os dados aparecem, mas "Corrigir dados" fica escondido', async () => {
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => json(REVIEW),
    });
    const { els, root } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(els['review-list']?.children).toHaveLength(1));

    expect(els.fix?.hidden).toBe(true);
  });

  it('"Corrigir dados" grava { templateId, values } numa chave do sessionStorage', async () => {
    const { sessionStorage } = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => json(REVIEW),
    });
    const { els, root } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els['review-list']?.children).toHaveLength(1));

    els.fix?.click();

    expect([...sessionStorage.keys()]).toEqual([HANDOFF_KEY]);
    expect(JSON.parse(sessionStorage.get(HANDOFF_KEY) ?? '')).toEqual({
      templateId: 'recibo',
      savedAt: NOW,
      values: REVIEW.values,
    });
    // O token nunca vai junto.
    expect(sessionStorage.get(HANDOFF_KEY)).not.toContain(token);
  });

  it.each([
    ['404', () => json({ error: 'not_found' }, 404)],
    ['fora do formato', () => json({ templateId: 'recibo' })],
    [
      'erro de rede',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('falha ao ler os dados (%s): aviso na tela e "Corrigir" sem gravar nada', async (_, route) => {
    const { sessionStorage } = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': route,
    });
    const { els, root, visible } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els['review-status']?.textContent).toContain('Não conseguimos'));

    els.fix?.click();

    expect(visible()).toEqual(['content']);
    expect(els.fix?.hidden).toBe(true);
    expect(sessionStorage.size).toBe(0);
  });
});

describe('/pedido: "Corrigir dados" não deixa dado esquecido na aba', () => {
  const routes = (summary: unknown = SUMMARY, review: unknown = REVIEW) => ({
    '/api/orders/current': () => json(summary),
    '/api/orders/current/preview': () => pdf(),
    '/api/orders/current/data': () => json(review),
  });

  it.each<[string, Partial<ClickLike>]>([
    ['Ctrl+clique', { ctrlKey: true }],
    ['Cmd+clique', { metaKey: true }],
    ['Shift+clique', { shiftKey: true }],
    ['Alt+clique', { altKey: true }],
    ['botão do meio', { button: 1 }],
  ])('%s (abre em outra aba/janela ou baixa): não grava nada', async (_, event) => {
    const { sessionStorage } = installBrowser(`#${token}`, routes());
    const { els, root } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els.fix?.hidden).toBe(false));

    els.fix?.click(event);

    expect(sessionStorage.size).toBe(0);
  });

  it('documento fora do diretório: "Corrigir dados" escondido e nada gravado', async () => {
    const { sessionStorage } = installBrowser(
      `#${token}`,
      routes({ ...SUMMARY, templateId: 'nao-existe' }, { ...REVIEW, templateId: 'nao-existe' }),
    );
    const { els, root } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els['review-list']?.children).toHaveLength(1));

    expect(els.fix?.hidden).toBe(true);
    els.fix?.click();

    expect(sessionStorage.size).toBe(0);
  });

  it('a página apaga ao abrir o que tenha sobrado de outro "Corrigir dados"', () => {
    const { sessionStorage } = installBrowser(`#${token}`, routes(), {
      [HANDOFF_KEY]: JSON.stringify({ templateId: 'recibo', savedAt: NOW, values: {} }),
      'outra-chave': 'fica',
    });

    initOrderPage(buildPage().root);

    expect([...sessionStorage.keys()]).toEqual(['outra-chave']);
  });

  it('awaiting_payment: a API não manda values; os dados aparecem e não há "Corrigir"', async () => {
    const { sessionStorage } = installBrowser(
      `#${token}`,
      routes({ ...SUMMARY, status: 'awaiting_payment' }, { ...REVIEW, values: undefined }),
    );
    const { els, root } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els['review-list']?.children).toHaveLength(1));

    els.fix?.click();

    expect(els.fix?.hidden).toBe(true);
    expect(sessionStorage.size).toBe(0);
  });
});

describe('/pedido: "tentar de novo" e volta pelo navegador (bfcache)', () => {
  it('"tentar de novo" volta o status dos dados para "Carregando seus dados..."', async () => {
    let summaryCalls = 0;
    let releaseData: (r: Response) => void = () => {};
    installBrowser(`#${token}`, {
      '/api/orders/current': () => {
        summaryCalls++;
        if (summaryCalls === 1) throw new TypeError('Failed to fetch');
        return json(SUMMARY);
      },
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => new Promise<Response>((r) => (releaseData = r)),
    });
    const { els, root, visible } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(visible()).toEqual(['error']));
    els['review-status']!.textContent = 'Não conseguimos carregar seus dados agora.';

    els.retry?.click();

    await vi.waitFor(() =>
      expect(els['review-status']?.textContent).toBe('Carregando seus dados...'),
    );
    releaseData(json(REVIEW));
    await vi.waitFor(() => expect(els['review-status']?.textContent).toBe(''));
  });

  it('voltou depois de "Corrigir dados": recarrega o pedido e mostra o aviso neutro, com Pagar e Corrigir', async () => {
    const { fetchFake, pageshow } = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => json(REVIEW),
    });
    const { els, root, visible } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els.fix?.hidden).toBe(false));
    els.fix?.click();
    const callsBefore = fetchFake.mock.calls.length;

    pageshow(true);

    await vi.waitFor(() => expect(els['fix-notice']?.hidden).toBe(false));
    await vi.waitFor(() => expect(els.fix?.hidden).toBe(false));
    expect(visible()).toEqual(['content']);
    expect(els.pay?.hidden).toBe(false);
    expect(fetchFake.mock.calls.slice(callsBefore).map(([url]) => String(url))).toContain(
      '/api/orders/current',
    );
  });

  it('voltou e o pedido mudou de estado (sumiu/venceu): a tela segue o estado novo', async () => {
    let summaryCalls = 0;
    const { pageshow } = installBrowser(`#${token}`, {
      '/api/orders/current': () =>
        ++summaryCalls === 1 ? json(SUMMARY) : json({ error: 'not_found' }, 404),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => json(REVIEW),
    });
    const { els, root, visible } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els.fix?.hidden).toBe(false));

    pageshow(true);

    await vi.waitFor(() => expect(visible()).toEqual(['not-found']));
  });

  it('sem "Corrigir dados": voltar mostra Pagar normalmente, sem aviso', async () => {
    const { pageshow } = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => json(REVIEW),
    });
    const { els, root } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els.fix?.hidden).toBe(false));

    pageshow(true);
    await vi.waitFor(() => expect(els.fix?.hidden).toBe(false));

    expect(els['fix-notice']?.hidden).toBe(true);
    expect(els.pay?.hidden).toBe(false);
  });

  it('pageshow sem bfcache (primeira carga) não consulta de novo', async () => {
    const { fetchFake, pageshow } = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': () => json(REVIEW),
    });
    const { els, root } = buildPage();
    initOrderPage(root);
    await vi.waitFor(() => expect(els.fix?.hidden).toBe(false));
    const calls = fetchFake.mock.calls.length;

    pageshow(false);

    expect(fetchFake.mock.calls.length).toBe(calls);
  });
});

describe('/pedido: "Confira seus dados" sem console', () => {
  it.each([
    ['sucesso', () => json(REVIEW)],
    ['500', () => json({ error: 'review_failed' }, 500)],
    ['corpo fora do formato com dados', () => json({ ...REVIEW, sections: 'Fulano Ficticio' })],
    ['JSON quebrado', () => new Response('{"templateId":', { status: 200 })],
  ])('%s: nenhuma linha de console (nem dado, nem token)', async (_, route) => {
    const spies = consoleSpies();
    installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
      '/api/orders/current/data': route,
    });
    const { els, root } = buildPage();

    initOrderPage(root);
    await vi.waitFor(() => expect(els['review-status']?.textContent).not.toContain('Carregando'));

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
