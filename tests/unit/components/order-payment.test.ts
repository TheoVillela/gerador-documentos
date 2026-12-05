/**
 * Etapas de pagamento da página /pedido num navegador FALSO (o projeto não tem jsdom):
 * Turnstile, envio do checkout, tela do Pix, consulta do status e botão copiar.
 * Relógio falso: a consulta a cada 5 s e o vencimento do Pix são controlados pelo teste.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initOrderPage } from '../../../src/components/order/order-page';
import { generateToken } from '../../../src/domain/token';

type Listener = (event?: { preventDefault(): void }) => void;

class FakeElement {
  hidden = false;
  textContent = '';
  focused = false;
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Listener>();
  private readonly heading: FakeElement | null;

  constructor(withHeading = false) {
    this.heading = withHeading ? new FakeElement() : null;
  }

  querySelector(selector: string) {
    return selector === 'h1' ? this.heading : null;
  }

  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, listener);
  }

  dispatch(type: string) {
    const event = { preventDefault: vi.fn() };
    this.listeners.get(type)?.(event);
    return event;
  }

  click() {
    this.dispatch('click');
  }

  focus() {
    this.focused = true;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
}

class FakeAnchor extends FakeElement {
  href = '';
}
class FakeIframe extends FakeElement {
  src = '';
}
class FakeImage extends FakeElement {
  src = '';
  override removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
}
class FakeButton extends FakeElement {
  disabled = false;
}
class FakeInput extends FakeElement {
  value = '';
  selected = false;
  checkValidity() {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.value);
  }
  select() {
    this.selected = true;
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
const EXPIRES = new Date(AGORA.getTime() + 30 * 60 * 1000);
const SITE_KEY = '1x00000000000000000000AA';
const EMAIL = 'zzq.ficticio@example.com';
const BR_CODE = '00020126FICTICIO6304ABCD';
const QR = 'iVBORw0KGgoAAAANSUhEUg==';

function buildPage() {
  const els: Record<string, FakeElement> = {
    ...Object.fromEntries(VIEWS.map((name) => [name, new FakeElement(true)])),
    'doc-name': new FakeElement(),
    price: new FakeElement(),
    'pix-doc-name': new FakeElement(),
    'pix-price': new FakeElement(),
    fix: new FakeAnchor(),
    retry: new FakeElement(),
    'preview-status': new FakeElement(),
    'preview-frame': new FakeIframe(),
    'preview-open': new FakeAnchor(),
    pay: new FakeButton(),
    'checkout-back': new FakeButton(),
    'checkout-form': new FakeElement(),
    email: new FakeInput(),
    'email-error': new FakeElement(),
    captcha: new FakeElement(),
    'captcha-error': new FakeElement(),
    'checkout-submit': new FakeButton(),
    'checkout-error': new FakeElement(),
    'pix-code-block': new FakeElement(),
    'pix-qr': new FakeImage(),
    'pix-code': new FakeInput(),
    'pix-copy': new FakeButton(),
    'pix-copy-status': new FakeElement(),
    'pix-status-title': new FakeElement(),
    'pix-status-text': new FakeElement(),
    'pix-email': new FakeElement(),
    'preparing-email-notice': new FakeElement(),
    'ready-email-notice': new FakeElement(),
    'pix-new': new FakeButton(),
    'pix-check': new FakeButton(),
    download: new FakeButton(),
    'download-status': new FakeElement(),
    'download-error': new FakeElement(),
    'download-deadline': new FakeElement(),
  };
  const root = {
    dataset: {
      templates: JSON.stringify({ recibo: { name: 'Recibo de pagamento', path: '/recibo' } }),
      turnstileSiteKey: SITE_KEY,
    },
    querySelector: (selector: string) =>
      els[/^\[data-el="([^"]+)"\]$/.exec(selector)?.[1] ?? ''] ?? null,
  };
  const visible = () => VIEWS.filter((name) => !els[name]?.hidden);
  return { els, root: root as unknown as HTMLElement, visible };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pdf = () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
const SUMMARY = { status: 'draft', templateId: 'recibo', templateVersion: 1, priceCents: 990 };
const CHECKOUT_OK = {
  status: 'awaiting_payment',
  priceCents: 990,
  pix: { copyPaste: BR_CODE, qrPngBase64: QR, expiresAt: EXPIRES.toISOString() },
};

type Route = (init: RequestInit | undefined) => Response | Promise<Response>;

function fakeTurnstile() {
  let callback: ((token: string) => void) | undefined;
  const api = {
    render: vi.fn((_container: unknown, options: { callback?: (t: string) => void }) => {
      callback = options.callback;
      return 'widget-1';
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  return { api, solve: (token = 'captcha-ok') => callback?.(token) };
}

function installBrowser(hash: string, routes: Record<string, Route>) {
  const replaceState = vi.fn();
  const fetchFake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes[String(input)];
    if (!route) throw new TypeError(`sem rota para ${String(input)}`);
    return route(init);
  });
  const turnstile = fakeTurnstile();
  const doc = { hidden: false, listeners: [] as (() => void)[] };
  const clipboard = { writeText: vi.fn<(text: string) => Promise<void>>(async () => {}) };
  vi.stubGlobal('window', {
    location: { hash, pathname: '/pedido' },
    turnstile: turnstile.api,
    addEventListener: () => {},
  });
  vi.stubGlobal('history', { replaceState });
  vi.stubGlobal('fetch', fetchFake);
  vi.stubGlobal('document', {
    get hidden() {
      return doc.hidden;
    },
    addEventListener: (_type: string, listener: () => void) => doc.listeners.push(listener),
  });
  vi.stubGlobal('navigator', { clipboard });
  vi.stubGlobal('HTMLAnchorElement', FakeAnchor);
  vi.stubGlobal('HTMLIFrameElement', FakeIframe);
  vi.stubGlobal('HTMLImageElement', FakeImage);
  vi.stubGlobal('HTMLButtonElement', FakeButton);
  vi.stubGlobal('HTMLInputElement', FakeInput);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://docgen.test/uuid-ficticio');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const setHidden = (hidden: boolean) => {
    doc.hidden = hidden;
    for (const listener of doc.listeners) listener();
  };
  return { replaceState, fetchFake, turnstile, clipboard, setHidden };
}

/** Deixa as promessas pendentes (fetch, json) andarem sem mexer no relógio. */
async function settle() {
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

let token: string;
beforeEach(() => {
  token = generateToken();
  vi.useFakeTimers({ now: AGORA });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Abre a página, espera a prévia e entra na etapa do e-mail. */
async function openCheckout(routes: Record<string, Route> = {}) {
  const browser = installBrowser(`#${token}`, {
    '/api/orders/current': () => json(SUMMARY),
    '/api/orders/current/preview': () => pdf(),
    // "Corrigir dados" só aparece depois que os dados chegam (e só em draft).
    '/api/orders/current/data': () => json({ templateId: 'recibo', sections: [], values: {} }),
    '/api/orders/current/checkout': () => json(CHECKOUT_OK),
    ...routes,
  });
  const page = buildPage();
  initOrderPage(page.root);
  await settle();
  expect(page.visible()).toEqual(['content']);
  page.els.pay?.click();
  await settle();
  return { ...browser, ...page };
}

async function submit(page: Awaited<ReturnType<typeof openCheckout>>, email = EMAIL) {
  (page.els.email as FakeInput).value = email;
  const event = page.els['checkout-form']?.dispatch('submit');
  await settle();
  return event;
}

function checkoutCalls(fetchFake: ReturnType<typeof installBrowser>['fetchFake']) {
  return fetchFake.mock.calls.filter(([url]) => String(url) === '/api/orders/current/checkout');
}

describe('/pedido: etapa do e-mail', () => {
  it('"Pagar com Pix" mostra a etapa e só então carrega o Turnstile, com a ação checkout', async () => {
    const page = await openCheckout();

    expect(page.visible()).toEqual(['checkout']);
    expect(page.els.checkout?.querySelector('h1')?.focused).toBe(true);
    expect(page.turnstile.api.render).toHaveBeenCalledOnce();
    expect(page.turnstile.api.render.mock.calls[0][1]).toMatchObject({
      sitekey: SITE_KEY,
      action: 'checkout',
    });
    expect(page.replaceState.mock.invocationCallOrder[0]).toBeLessThan(
      page.turnstile.api.render.mock.invocationCallOrder[0],
    );
  });

  it('o Turnstile não é renderizado antes de a pessoa pedir para pagar', async () => {
    const browser = installBrowser(`#${token}`, {
      '/api/orders/current': () => json(SUMMARY),
      '/api/orders/current/preview': () => pdf(),
    });
    initOrderPage(buildPage().root);
    await settle();

    expect(browser.turnstile.api.render).not.toHaveBeenCalled();
  });

  it('envia e-mail e token do captcha com o Bearer, sem token na URL', async () => {
    const page = await openCheckout();
    page.turnstile.solve('captcha-ok');

    const event = await submit(page);

    expect(event?.preventDefault).toHaveBeenCalled();
    const [[url, init]] = checkoutCalls(page.fetchFake);
    expect(String(url)).not.toContain(token);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual({ email: EMAIL, captchaToken: 'captcha-ok' });
  });

  it('e-mail inválido: mensagem no campo, sem chamar a API', async () => {
    const page = await openCheckout();
    page.turnstile.solve();

    await submit(page, 'sem-arroba');

    expect(checkoutCalls(page.fetchFake)).toHaveLength(0);
    expect(page.els['email-error']?.textContent).not.toBe('');
    expect(page.els.email?.attributes.get('aria-invalid')).toBe('true');
    expect(page.els.email?.focused).toBe(true);
  });

  it('sem resolver o captcha: avisa, sem chamar a API', async () => {
    const page = await openCheckout();

    await submit(page);

    expect(checkoutCalls(page.fetchFake)).toHaveLength(0);
    expect(page.els['captcha-error']?.textContent).toContain('robô');
  });

  it('o token do captcha é usado uma vez só: o widget é resetado depois do envio', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error: 'payment_provider_unavailable' }, 502),
    });
    page.turnstile.solve();

    await submit(page);
    expect(page.els['checkout-error']?.textContent).toContain('Pix');
    await submit(page);

    expect(page.turnstile.api.reset).toHaveBeenCalled();
    expect(checkoutCalls(page.fetchFake)).toHaveLength(1);
    expect(page.els['captcha-error']?.textContent).toContain('robô');
  });

  it('422: mensagem no campo de e-mail', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error: 'invalid_email' }, 422),
    });
    page.turnstile.solve();

    await submit(page);

    expect(page.visible()).toEqual(['checkout']);
    expect(page.els['email-error']?.textContent).toContain('e-mail');
  });

  it('409: pedido já pago → segue para a entrega ("Preparando o seu documento...")', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error: 'already_paid' }, 409),
    });
    page.turnstile.solve();

    await submit(page);

    expect(page.visible()).toEqual(['preparing']);
  });

  it('404: pedido sumiu → "não encontrado"', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error: 'not_found' }, 404),
    });
    page.turnstile.solve();

    await submit(page);

    expect(page.visible()).toEqual(['not-found']);
  });

  it('"Voltar para a prévia" volta para o conteúdo', async () => {
    const page = await openCheckout();

    page.els['checkout-back']?.click();

    expect(page.visible()).toEqual(['content']);
  });
});

describe('/pedido: tela do Pix', () => {
  async function openPix(routes: Record<string, Route> = {}) {
    const page = await openCheckout(routes);
    page.turnstile.solve();
    await submit(page);
    return page;
  }

  it('mostra o QR como data: PNG, o copia e cola e "Aguardando o pagamento"', async () => {
    const page = await openPix();

    expect(page.visible()).toEqual(['pix']);
    expect((page.els['pix-qr'] as FakeImage).src).toBe(`data:image/png;base64,${QR}`);
    expect(page.els['pix-qr']?.hidden).toBe(false);
    expect((page.els['pix-code'] as FakeInput).value).toBe(BR_CODE);
    expect(page.els['pix-status-title']?.textContent).toBe('Aguardando o pagamento');
    expect(page.els['pix-status-text']?.textContent).toContain('O código vale até');
    expect(page.els['pix-new']?.hidden).toBe(true);
  });

  it('mostra para onde vai o link (o e-mail digitado), antes de pagar', async () => {
    const page = await openPix();

    expect(page.els['pix-email']?.textContent).toBe(`O link do documento vai para ${EMAIL}.`);
  });

  it('e-mail com espaços nas pontas: mostra o mesmo valor enviado à API, sem os espaços', async () => {
    const page = await openCheckout();
    page.turnstile.solve();
    await submit(page, `  ${EMAIL}  `);

    const [[, init]] = page.fetchFake.mock.calls.filter(
      ([url]) => String(url) === '/api/orders/current/checkout',
    );
    expect(JSON.parse(String(init?.body)).email).toBe(EMAIL);
    expect(page.els['pix-email']?.textContent).toBe(`O link do documento vai para ${EMAIL}.`);
  });

  it('checkout recusado (422): não mostra e-mail nenhum na tela do Pix', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error: 'invalid_email' }, 422),
    });
    page.turnstile.solve();
    await submit(page);

    expect(page.els['pix-email']?.textContent).toBe('');
  });

  it('pago depois do Pix: "Preparando" cita o e-mail desta aba e pede para baixar agora', async () => {
    let status = 'awaiting_payment';
    const page = await openPix({
      '/api/orders/current': () => json({ ...SUMMARY, status }),
    });
    status = 'paid';
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    expect(page.visible()).toEqual(['preparing']);
    const notice = page.els['preparing-email-notice']?.textContent ?? '';
    expect(notice).toContain(`Também mandamos este link para ${EMAIL}.`);
    expect(notice).toContain('Baixe o PDF agora');
    expect(notice).toContain('spam');
  });

  it('sem QR: esconde a imagem e mantém o copia e cola', async () => {
    const page = await openPix({
      '/api/orders/current/checkout': () =>
        json({ ...CHECKOUT_OK, pix: { ...CHECKOUT_OK.pix, qrPngBase64: null } }),
    });

    expect(page.els['pix-qr']?.hidden).toBe(true);
    expect((page.els['pix-code'] as FakeInput).value).toBe(BR_CODE);
  });

  it('consulta o status a cada 5 s e segue para a entrega quando vira paid', async () => {
    let status = 'awaiting_payment';
    const page = await openPix({
      '/api/orders/current': () => json({ ...SUMMARY, status }),
    });
    const consultas = () =>
      page.fetchFake.mock.calls.filter(([url]) => String(url) === '/api/orders/current').length;
    const antes = consultas();

    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(consultas()).toBe(antes + 1);
    expect(page.visible()).toEqual(['pix']);

    status = 'paid';
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    expect(page.visible()).toEqual(['preparing']);
    expect(page.els.preparing?.querySelector('h1')?.focused).toBe(true);
    // Depois de confirmado, a espera do Pix para; a da entrega tem teto próprio (~1 min).
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const depois = consultas();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(consultas()).toBe(depois);
  });

  it('aba oculta: para de consultar; ao voltar, confere na hora', async () => {
    const page = await openPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    const consultas = () =>
      page.fetchFake.mock.calls.filter(([url]) => String(url) === '/api/orders/current').length;
    page.setHidden(true);
    const antes = consultas();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(consultas()).toBe(antes);

    page.setHidden(false);
    await settle();
    expect(consultas()).toBe(antes + 1);
  });

  it('Pix vencido: esconde o código, mostra "Gerar novo Pix" e para de consultar depois da folga', async () => {
    const page = await openPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    const consultas = () =>
      page.fetchFake.mock.calls.filter(([url]) => String(url) === '/api/orders/current').length;

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000 + 5_000);
    await settle();
    expect(page.els['pix-status-title']?.textContent).toBe('Este Pix venceu');
    expect(page.els['pix-code-block']?.hidden).toBe(true);
    expect(page.els['pix-new']?.hidden).toBe(false);
    expect(page.els['pix-new']?.focused).toBe(true);

    await vi.advanceTimersByTimeAsync(3 * 60 * 1000);
    const parado = consultas();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(consultas()).toBe(parado);
  });

  it('"Gerar novo Pix" volta para a etapa do e-mail com um desafio novo', async () => {
    const page = await openPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    await vi.advanceTimersByTimeAsync(31 * 60 * 1000);
    await settle();
    const resets = page.turnstile.api.reset.mock.calls.length;

    page.els['pix-new']?.click();
    await settle();

    expect(page.visible()).toEqual(['checkout']);
    expect((page.els.email as FakeInput).value).toBe(EMAIL);
    expect(page.turnstile.api.reset.mock.calls.length).toBeGreaterThan(resets);
  });

  it('Copiar usa a Clipboard API', async () => {
    const page = await openPix();

    page.els['pix-copy']?.click();
    await settle();

    expect(page.clipboard.writeText).toHaveBeenCalledWith(BR_CODE);
    expect(page.els['pix-copy-status']?.textContent).toContain('copiado');
  });

  it('Copiar sem Clipboard API seleciona o código', async () => {
    const page = await openPix();
    page.clipboard.writeText.mockRejectedValueOnce(new Error('NotAllowedError'));

    page.els['pix-copy']?.click();
    await settle();

    expect((page.els['pix-code'] as FakeInput).selected).toBe(true);
    expect(page.els['pix-copy-status']?.textContent).toContain('selecionado');
  });
});

describe('/pedido: pedido já pago ao abrir', () => {
  it('delivered → direto para "Seu documento está pronto.", sem prévia', async () => {
    const browser = installBrowser(`#${token}`, {
      '/api/orders/current': () => json({ ...SUMMARY, status: 'delivered' }),
    });
    const page = buildPage();

    initOrderPage(page.root);
    await settle();

    expect(page.visible()).toEqual(['ready']);
    expect(browser.fetchFake).toHaveBeenCalledOnce();
    // Aberto pelo link (sem checkout nesta aba): não cita e-mail nenhum, mas pede para baixar.
    const notice = page.els['ready-email-notice']?.textContent ?? '';
    expect(notice).not.toContain('@');
    expect(notice).not.toContain('mandamos');
    expect(notice).toContain('Baixe o PDF agora');
  });

  it('paid → "Preparando o seu documento...", sem prévia', async () => {
    const browser = installBrowser(`#${token}`, {
      '/api/orders/current': () => json({ ...SUMMARY, status: 'paid' }),
    });
    const page = buildPage();

    initOrderPage(page.root);
    await settle();

    expect(page.visible()).toEqual(['preparing']);
    const urls = browser.fetchFake.mock.calls.map(([url]) => String(url));
    expect(urls).not.toContain('/api/orders/current/preview');
  });
});

describe('/pedido: nada vaza no console', () => {
  it('fluxo completo sem nenhuma linha de console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const page = await openCheckout();
    page.turnstile.solve();
    await submit(page);
    await vi.advanceTimersByTimeAsync(10_000);

    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

async function abrirPix(routes: Record<string, Route> = {}) {
  const page = await openCheckout(routes);
  page.turnstile.solve();
  await submit(page);
  return page;
}

/** A primeira chamada é a carga da página (pedido em draft); as seguintes, as consultas. */
function depoisDaCarga(route: Route): Route {
  let primeira = true;
  return (init) => {
    if (primeira) {
      primeira = false;
      return json(SUMMARY);
    }
    return route(init);
  };
}

function consultasDeStatus(fetchFake: ReturnType<typeof installBrowser>['fetchFake']) {
  return fetchFake.mock.calls.filter(([url]) => String(url) === '/api/orders/current').length;
}

describe('/pedido: erros do checkout', () => {
  it('403 captcha_failed: mensagem do robô, widget resetado e o token antigo não é reenviado', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error: 'captcha_failed' }, 403),
    });
    page.turnstile.solve('captcha-usado');

    await submit(page);

    expect(page.visible()).toEqual(['checkout']);
    expect(page.els['checkout-error']?.textContent).toContain('robô');
    expect(page.turnstile.api.reset).toHaveBeenCalledWith('widget-1');
    await submit(page);
    expect(checkoutCalls(page.fetchFake)).toHaveLength(1);
  });

  it('403 e depois um desafio novo resolvido: reenvia com o token NOVO', async () => {
    let status = 403;
    const page = await openCheckout({
      '/api/orders/current/checkout': () =>
        status === 403 ? json({ error: 'captcha_failed' }, 403) : json(CHECKOUT_OK),
    });
    page.turnstile.solve('captcha-1');
    await submit(page);

    status = 200;
    page.turnstile.solve('captcha-2');
    await submit(page);

    const corpos = checkoutCalls(page.fetchFake).map(([, init]) => JSON.parse(String(init?.body)));
    expect(corpos.map((c) => c.captchaToken)).toEqual(['captcha-1', 'captcha-2']);
    expect(page.visible()).toEqual(['pix']);
  });

  it.each([
    [502, 'payment_provider_unavailable', 'Não conseguimos gerar o Pix agora'],
    [503, 'captcha_unavailable', 'verificação anti-robô está indisponível'],
    [500, 'internal_error', 'Algo deu errado'],
  ])('%i %s: mostra "%s" e continua na etapa do e-mail', async (status, error, mensagem) => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error }, status),
    });
    page.turnstile.solve();

    await submit(page);

    expect(page.visible()).toEqual(['checkout']);
    expect(page.els['checkout-error']?.textContent).toContain(mensagem);
    expect(page.els['email-error']?.textContent).toBe('');
  });

  it('rede caiu no envio: mensagem de conexão e botão liberado', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => Promise.reject(new TypeError('Failed to fetch')),
    });
    page.turnstile.solve();

    await submit(page);

    expect(page.els['checkout-error']?.textContent).toContain('conexão');
    expect((page.els['checkout-submit'] as FakeButton).disabled).toBe(false);
  });

  it('200 com corpo fora do formato: não mostra Pix, mostra erro genérico', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ status: 'awaiting_payment', pix: null }),
    });
    page.turnstile.solve();

    await submit(page);

    expect(page.visible()).toEqual(['checkout']);
    expect(page.els['checkout-error']?.textContent).toContain('Algo deu errado');
  });

  it('enquanto envia, o botão fica desabilitado com "Gerando o Pix..."', async () => {
    let responder: (r: Response) => void = () => {};
    const page = await openCheckout({
      '/api/orders/current/checkout': () => new Promise<Response>((r) => (responder = r)),
    });
    page.turnstile.solve();

    await submit(page);
    const botao = page.els['checkout-submit'] as FakeButton;
    expect(botao.disabled).toBe(true);
    expect(botao.textContent).toBe('Gerando o Pix...');

    responder(json(CHECKOUT_OK));
    await settle();
    expect(botao.disabled).toBe(false);
  });
});

describe('/pedido: consulta do status', () => {
  it('a primeira consulta só acontece 5 s depois de mostrar o Pix', async () => {
    const page = await abrirPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    const antes = consultasDeStatus(page.fetchFake);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(consultasDeStatus(page.fetchFake)).toBe(antes);

    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(consultasDeStatus(page.fetchFake)).toBe(antes + 1);
  });

  it('status delivered: vai direto para "pronto"', async () => {
    const page = await abrirPix({
      '/api/orders/current': depoisDaCarga(() => json({ ...SUMMARY, status: 'delivered' })),
    });

    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    expect(page.visible()).toEqual(['ready']);
  });

  it.each([
    ['404 (pedido sumiu)', () => json({ error: 'not_found' }, 404)],
    ['status expired (a limpeza apagou)', () => json({ ...SUMMARY, status: 'expired' })],
  ])('%s → "não encontrado" e para de consultar', async (_caso, route) => {
    const page = await abrirPix({ '/api/orders/current': depoisDaCarga(route) });

    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    expect(page.visible()).toEqual(['not-found']);
    const parado = consultasDeStatus(page.fetchFake);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(consultasDeStatus(page.fetchFake)).toBe(parado);
  });

  it.each([
    ['500', () => json({ error: 'internal_error' }, 500)],
    ['rede caiu', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['JSON quebrado', () => new Response('{', { status: 200 })],
  ])('erro passageiro (%s): continua esperando e consultando', async (_caso, route) => {
    const page = await abrirPix({ '/api/orders/current': depoisDaCarga(route) });
    const antes = consultasDeStatus(page.fetchFake);

    await vi.advanceTimersByTimeAsync(15_000);
    await settle();

    expect(page.visible()).toEqual(['pix']);
    expect(consultasDeStatus(page.fetchFake)).toBe(antes + 3);
  });

  it('para exatamente no vencimento + 2 min: nenhuma consulta depois disso', async () => {
    const page = await abrirPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    const antes = consultasDeStatus(page.fetchFake);

    await vi.advanceTimersByTimeAsync(32 * 60 * 1000);
    await settle();
    const noLimite = consultasDeStatus(page.fetchFake);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

    // 32 min / 5 s = 384 consultas; nenhuma depois do vencimento + folga.
    expect(noLimite - antes).toBe(384);
    expect(consultasDeStatus(page.fetchFake)).toBe(noLimite);
    expect(page.els['pix-status-title']?.textContent).toBe('Este Pix venceu');
    expect(page.els['pix-check']?.hidden).toBe(false);
  });

  it('pagamento que cai na folga depois do vencimento ainda segue para a entrega', async () => {
    let status = 'awaiting_payment';
    const page = await abrirPix({ '/api/orders/current': () => json({ ...SUMMARY, status }) });

    await vi.advanceTimersByTimeAsync(31 * 60 * 1000);
    await settle();
    expect(page.els['pix-status-title']?.textContent).toBe('Este Pix venceu');

    status = 'paid';
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    expect(page.visible()).toEqual(['preparing']);
  });

  it('no teto de consultas (Pix longo) para e mostra "Verificar pagamento"; o botão retoma', async () => {
    let status = 'awaiting_payment';
    const longo = new Date(AGORA.getTime() + 24 * 60 * 60 * 1000).toISOString();
    const page = await abrirPix({
      '/api/orders/current': () => json({ ...SUMMARY, status }),
      '/api/orders/current/checkout': () =>
        json({ ...CHECKOUT_OK, pix: { ...CHECKOUT_OK.pix, expiresAt: longo } }),
    });
    const antes = consultasDeStatus(page.fetchFake);

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    await settle();

    expect(consultasDeStatus(page.fetchFake) - antes).toBe(400);
    expect(page.els['pix-status-title']?.textContent).toBe('Paramos de atualizar sozinho');
    expect(page.els['pix-check']?.hidden).toBe(false);

    status = 'paid';
    page.els['pix-check']?.click();
    await settle();
    expect(page.visible()).toEqual(['preparing']);
  });

  it('aba oculta durante a consulta em andamento: não agenda a próxima até a aba voltar', async () => {
    let responder: (r: Response) => void = () => {};
    const page = await abrirPix({
      '/api/orders/current': depoisDaCarga(() => new Promise<Response>((r) => (responder = r))),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const antes = consultasDeStatus(page.fetchFake);

    page.setHidden(true);
    responder(json({ ...SUMMARY, status: 'awaiting_payment' }));
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(consultasDeStatus(page.fetchFake)).toBe(antes);
  });

  it('aba oculta não gasta consultas do teto nem para de vez: ao voltar, consulta e segue a cada 5 s', async () => {
    const page = await abrirPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    page.setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    const antes = consultasDeStatus(page.fetchFake);

    page.setHidden(false);
    await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();

    expect(consultasDeStatus(page.fetchFake)).toBe(antes + 3);
  });

  it('voltar para a etapa do e-mail ("Gerar novo Pix") para a consulta', async () => {
    const page = await abrirPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    await vi.advanceTimersByTimeAsync(31 * 60 * 1000);
    await settle();

    page.els['pix-new']?.click();
    await settle();
    const parado = consultasDeStatus(page.fetchFake);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(consultasDeStatus(page.fetchFake)).toBe(parado);
  });
});

describe('/pedido: o token do pedido não vaza', () => {
  it('não vai para o Turnstile, para a área de transferência nem para URL alguma', async () => {
    const page = await abrirPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    page.els['pix-copy']?.click();
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();

    expect(JSON.stringify(page.turnstile.api.render.mock.calls)).not.toContain(token);
    expect(JSON.stringify(page.clipboard.writeText.mock.calls)).not.toContain(token);
    for (const [url, init] of page.fetchFake.mock.calls) {
      expect(String(url)).not.toContain(token);
      expect(String(init?.body ?? '')).not.toContain(token);
    }
    const textos = Object.values(page.els).map((e) =>
      [
        e.textContent,
        (e as Partial<FakeInput>).value ?? '',
        (e as Partial<FakeImage>).src ?? '',
      ].join(' '),
    );
    expect(textos.join('\n')).not.toContain(token);
  });

  it('toda chamada à API leva o token só no header Authorization', async () => {
    const page = await abrirPix({
      '/api/orders/current': () => json({ ...SUMMARY, status: 'awaiting_payment' }),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    for (const [, init] of page.fetchFake.mock.calls) {
      expect(init?.headers).toMatchObject({ authorization: `Bearer ${token}` });
    }
  });
});

describe('/pedido: "Corrigir dados" some quando o Pix é gerado nesta aba', () => {
  it('antes do Pix (draft): "Corrigir dados" aparece', async () => {
    const page = await openCheckout();

    expect(page.els.fix?.hidden).toBe(false);
  });

  it('Pix gerado (caminho onEmail): "Corrigir dados" fica escondido', async () => {
    const page = await abrirPix();

    expect(page.visible()).toEqual(['pix']);
    expect(page.els.fix?.hidden).toBe(true);
  });

  it('"Gerar novo Pix" e depois "Voltar para a prévia": continua escondido', async () => {
    // Ninguém corrige os dados (pedido novo) e depois paga o Pix antigo com os velhos.
    const page = await abrirPix();
    page.els['pix-new']?.click();
    await settle();

    page.els['checkout-back']?.click();

    expect(page.visible()).toEqual(['content']);
    expect(page.els.fix?.hidden).toBe(true);
  });

  it('checkout recusado (Pix não gerado): "Corrigir dados" continua disponível', async () => {
    const page = await openCheckout({
      '/api/orders/current/checkout': () => json({ error: 'invalid_email' }, 422),
    });
    page.turnstile.solve();

    await submit(page);

    expect(page.els.fix?.hidden).toBe(false);
  });

  it('200 com corpo fora do formato (Pix não mostrado): "Corrigir dados" continua disponível', async () => {
    const page = await openCheckout({ '/api/orders/current/checkout': () => json({ ok: 1 }) });
    page.turnstile.solve();

    await submit(page);

    expect(page.els.fix?.hidden).toBe(false);
  });
});
