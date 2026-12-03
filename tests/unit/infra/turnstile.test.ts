import { afterEach, describe, expect, it, vi } from 'vitest';
import { TurnstileVerifier } from '../../../src/infra/turnstile';

const SECRET = '1x0000000000000000000000000000000AA'; // chave de teste oficial (pública)
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

type FetchArgs = Parameters<typeof fetch>;

/** `fetch` falso: registra a chamada e devolve a resposta montada pelo teste. Sem rede. */
function fakeFetch(respond: () => Response | Promise<Response>) {
  return vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => respond());
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function verifier(fetchImpl: typeof fetch, timeoutMs?: number) {
  return new TurnstileVerifier({ secretKey: SECRET, fetch: fetchImpl, timeoutMs });
}

describe('TurnstileVerifier: requisição', () => {
  it('faz POST no siteverify com secret, response e remoteip no corpo', async () => {
    const fetchSpy = fakeFetch(() => json({ success: true }));

    await verifier(fetchSpy).verify('token-do-widget', '203.0.113.7');

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(SITEVERIFY);
    expect(init?.method).toBe('POST');
    const body = init?.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('secret')).toBe(SECRET);
    expect(body.get('response')).toBe('token-do-widget');
    expect(body.get('remoteip')).toBe('203.0.113.7');
  });

  it('sem IP não envia o campo remoteip', async () => {
    const fetchSpy = fakeFetch(() => json({ success: true }));

    await verifier(fetchSpy).verify('token-do-widget', null);

    const body = fetchSpy.mock.calls[0][1]?.body as FormData;
    expect(body.has('remoteip')).toBe(false);
  });

  it('passa um AbortSignal para o fetch (timeout)', async () => {
    const fetchSpy = fakeFetch(() => json({ success: true }));

    await verifier(fetchSpy).verify('token-do-widget', null);

    expect(fetchSpy.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('TurnstileVerifier: resultado', () => {
  it('success: true → ok', async () => {
    const result = await verifier(fakeFetch(() => json({ success: true }))).verify('t', null);

    expect(result).toBe('ok');
  });

  it('success: false (token vencido ou já usado) → rejected', async () => {
    const resposta = { success: false, 'error-codes': ['timeout-or-duplicate'] };

    const result = await verifier(fakeFetch(() => json(resposta))).verify('t', null);

    expect(result).toBe('rejected');
  });

  it.each([
    ['success como string "true"', { success: 'true' }],
    ['success como 1', { success: 1 }],
    ['sem o campo success', { hostname: 'example.com' }],
    ['JSON null', null],
    ['JSON array', [true]],
    ['JSON número', 1],
  ])('%s → rejected (só aceita success === true)', async (_, body) => {
    const result = await verifier(fakeFetch(() => json(body))).verify('t', null);

    expect(result).toBe('rejected');
  });

  it.each([400, 429, 500, 503])('HTTP %i → unavailable', async (status) => {
    const result = await verifier(fakeFetch(() => json({ success: true }, status))).verify(
      't',
      null,
    );

    expect(result).toBe('unavailable');
  });

  it('erro de rede → unavailable', async () => {
    const fetchQuebrado = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));

    const result = await verifier(fetchQuebrado).verify('t', null);

    expect(result).toBe('unavailable');
  });

  it('corpo que não é JSON → unavailable', async () => {
    const html = () => new Response('<html>erro</html>', { status: 200 });

    const result = await verifier(fakeFetch(html)).verify('t', null);

    expect(result).toBe('unavailable');
  });

  it('resposta que nunca chega → unavailable depois do timeout', async () => {
    // Imita o fetch real: nunca responde, mas rejeita quando o signal aborta.
    const fetchPendurado = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const inicio = Date.now();

    const result = await verifier(fetchPendurado, 20).verify('t', null);

    expect(result).toBe('unavailable');
    expect(Date.now() - inicio).toBeLessThan(2000);
  });
});

describe('TurnstileVerifier: entrada recusada sem ir à rede', () => {
  it('token vazio → rejected sem chamar o fetch', async () => {
    const fetchSpy = fakeFetch(() => json({ success: true }));

    const result = await verifier(fetchSpy).verify('', '203.0.113.7');

    expect(result).toBe('rejected');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('token com 2049 caracteres → rejected sem chamar o fetch', async () => {
    const fetchSpy = fakeFetch(() => json({ success: true }));

    const result = await verifier(fetchSpy).verify('a'.repeat(2049), null);

    expect(result).toBe('rejected');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('token com exatamente 2048 caracteres vai para a Cloudflare', async () => {
    const fetchSpy = fakeFetch(() => json({ success: true }));

    const result = await verifier(fetchSpy).verify('a'.repeat(2048), null);

    expect(result).toBe('ok');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('TurnstileVerifier: configuração', () => {
  it('construir sem segredo não lança (não derruba o /api/health)', () => {
    expect(() => new TurnstileVerifier({ secretKey: '' })).not.toThrow();
  });

  it('verify sem segredo lança erro de configuração e não chama o fetch', async () => {
    const fetchSpy = fakeFetch(() => json({ success: true }));
    const semSegredo = new TurnstileVerifier({ secretKey: '', fetch: fetchSpy });

    await expect(semSegredo.verify('t', null)).rejects.toThrow('TURNSTILE_SECRET_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('segredo undefined (binding ausente no Worker) também lança no verify', async () => {
    const semBinding = new TurnstileVerifier({
      secretKey: undefined as unknown as string,
      fetch: fakeFetch(() => json({ success: true })),
    });

    await expect(semBinding.verify('t', null)).rejects.toThrow('TURNSTILE_SECRET_KEY');
  });
});

describe('TurnstileVerifier: fetch global', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('chama o fetch global sem "this" da instância (no workerd isso lança Illegal invocation)', async () => {
    // Imita o workerd: o fetch global só aceita ser chamado como função solta.
    const strictFetch = vi.fn(function (this: unknown) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return Promise.resolve(Response.json({ success: true }));
    });
    vi.stubGlobal('fetch', strictFetch);

    const result = await new TurnstileVerifier({ secretKey: SECRET }).verify('token', null);

    expect(result).toBe('ok');
    expect(strictFetch).toHaveBeenCalledOnce();
  });

  it('indisponível loga warn com o nome do erro, nunca a mensagem nem o token', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('falha com zzq-token-secreto'))),
    );

    const result = await new TurnstileVerifier({ secretKey: SECRET }).verify('zzq-token', null);

    expect(result).toBe('unavailable');
    expect(warn).toHaveBeenCalledOnce();
    const line = String(warn.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      level: 'warn',
      event: 'captcha.unavailable',
      error: 'TypeError',
    });
    expect(line).not.toContain('zzq');
  });
});
