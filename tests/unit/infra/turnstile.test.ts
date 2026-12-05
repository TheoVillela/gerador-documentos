import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnvironment, type AppEnvironment } from '../../../src/infra/environment';
import {
  parseAllowedHostnames,
  TURNSTILE_TEST_SECRET_KEYS,
  TurnstileVerifier,
} from '../../../src/infra/turnstile';

const SECRET = '1x0000000000000000000000000000000AA'; // chave de teste oficial (pública)
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ACTION = 'create_order';
const HOST = 'docgen.test';
/** Resposta de sucesso de uma chave real: ação e hostname esperados. */
const OK = { success: true, action: ACTION, hostname: HOST };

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
  return new TurnstileVerifier({
    environment: 'development',
    secretKey: SECRET,
    allowedHostnames: [HOST],
    fetch: fetchImpl,
    timeoutMs,
  });
}

describe('TurnstileVerifier: requisição', () => {
  it('faz POST no siteverify com secret, response e remoteip no corpo', async () => {
    const fetchSpy = fakeFetch(() => json(OK));

    await verifier(fetchSpy).verify('token-do-widget', '203.0.113.7', ACTION);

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
    const fetchSpy = fakeFetch(() => json(OK));

    await verifier(fetchSpy).verify('token-do-widget', null, ACTION);

    const body = fetchSpy.mock.calls[0][1]?.body as FormData;
    expect(body.has('remoteip')).toBe(false);
  });

  it('passa um AbortSignal para o fetch (timeout)', async () => {
    const fetchSpy = fakeFetch(() => json(OK));

    await verifier(fetchSpy).verify('token-do-widget', null, ACTION);

    expect(fetchSpy.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('TurnstileVerifier: resultado', () => {
  it('success: true → ok', async () => {
    const result = await verifier(fakeFetch(() => json(OK))).verify('t', null, ACTION);

    expect(result).toBe('ok');
  });

  it('success: false (token vencido ou já usado) → rejected', async () => {
    const resposta = { success: false, 'error-codes': ['timeout-or-duplicate'] };

    const result = await verifier(fakeFetch(() => json(resposta))).verify('t', null, ACTION);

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
    const result = await verifier(fakeFetch(() => json(body))).verify('t', null, ACTION);

    expect(result).toBe('rejected');
  });

  it.each([400, 429, 500, 503])('HTTP %i → unavailable', async (status) => {
    const result = await verifier(fakeFetch(() => json(OK, status))).verify('t', null, ACTION);

    expect(result).toBe('unavailable');
  });

  it('erro de rede → unavailable', async () => {
    const fetchQuebrado = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('fetch failed')));

    const result = await verifier(fetchQuebrado).verify('t', null, ACTION);

    expect(result).toBe('unavailable');
  });

  it('corpo que não é JSON → unavailable', async () => {
    const html = () => new Response('<html>erro</html>', { status: 200 });

    const result = await verifier(fakeFetch(html)).verify('t', null, ACTION);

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

    const result = await verifier(fetchPendurado, 20).verify('t', null, ACTION);

    expect(result).toBe('unavailable');
    expect(Date.now() - inicio).toBeLessThan(2000);
  });
});

describe('TurnstileVerifier: entrada recusada sem ir à rede', () => {
  it('token vazio → rejected sem chamar o fetch', async () => {
    const fetchSpy = fakeFetch(() => json(OK));

    const result = await verifier(fetchSpy).verify('', '203.0.113.7', ACTION);

    expect(result).toBe('rejected');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('token com 2049 caracteres → rejected sem chamar o fetch', async () => {
    const fetchSpy = fakeFetch(() => json(OK));

    const result = await verifier(fetchSpy).verify('a'.repeat(2049), null, ACTION);

    expect(result).toBe('rejected');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('token com exatamente 2048 caracteres vai para a Cloudflare', async () => {
    const fetchSpy = fakeFetch(() => json(OK));

    const result = await verifier(fetchSpy).verify('a'.repeat(2048), null, ACTION);

    expect(result).toBe('ok');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('TurnstileVerifier: configuração', () => {
  it('construir sem segredo não lança (não derruba o /api/health)', () => {
    expect(
      () =>
        new TurnstileVerifier({
          environment: 'development',
          secretKey: '',
          allowedHostnames: [HOST],
        }),
    ).not.toThrow();
  });

  it('verify sem segredo lança erro de configuração e não chama o fetch', async () => {
    const fetchSpy = fakeFetch(() => json(OK));
    const semSegredo = new TurnstileVerifier({
      environment: 'development',
      secretKey: '',
      allowedHostnames: [HOST],
      fetch: fetchSpy,
    });

    await expect(semSegredo.verify('t', null, ACTION)).rejects.toThrow('TURNSTILE_SECRET_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('segredo undefined (binding ausente no Worker) também lança no verify', async () => {
    const semBinding = new TurnstileVerifier({
      environment: 'development',
      secretKey: undefined as unknown as string,
      allowedHostnames: [HOST],
      fetch: fakeFetch(() => json(OK)),
    });

    await expect(semBinding.verify('t', null, ACTION)).rejects.toThrow('TURNSTILE_SECRET_KEY');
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
      return Promise.resolve(Response.json(OK));
    });
    vi.stubGlobal('fetch', strictFetch);

    const result = await new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: [HOST],
    }).verify('token', null, ACTION);

    expect(result).toBe('ok');
    expect(strictFetch).toHaveBeenCalledOnce();
  });

  it('indisponível loga warn com o nome do erro, nunca a mensagem nem o token', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('falha com zzq-token-secreto'))),
    );

    const result = await new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: [HOST],
    }).verify('zzq-token', null, ACTION);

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

describe('TurnstileVerifier: ação e hostname', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ação e hostname esperados → ok', async () => {
    const result = await verifier(fakeFetch(() => json(OK))).verify('t', null, ACTION);

    expect(result).toBe('ok');
  });

  it.each([
    ['ação de outro formulário', { ...OK, action: 'login' }],
    ['ação vazia', { ...OK, action: '' }],
    ['sem ação (chave real)', { success: true, hostname: HOST }],
    ['ação com maiúsculas', { ...OK, action: 'CREATE_ORDER' }],
  ])('%s → rejected', async (_, body) => {
    const result = await verifier(fakeFetch(() => json(body))).verify('t', null, ACTION);

    expect(result).toBe('rejected');
  });

  it.each([
    ['hostname fora da lista', { ...OK, hostname: 'site-do-atacante.example' }],
    ['subdomínio não listado', { ...OK, hostname: `evil.${HOST}` }],
    ['sem hostname', { success: true, action: ACTION }],
    ['hostname não-string', { ...OK, hostname: ['docgen.test'] }],
  ])('%s → rejected', async (_, body) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await verifier(fakeFetch(() => json(body))).verify('t', null, ACTION);

    expect(result).toBe('rejected');
  });

  it('hostname compara sem diferenciar maiúsculas (na resposta e na lista)', async () => {
    const v = new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: [' DocGen.TEST '],
      fetch: fakeFetch(() => json({ ...OK, hostname: 'DOCGEN.test' })),
    });

    expect(await v.verify('t', null, ACTION)).toBe('ok');
  });

  it('aceita qualquer hostname da lista', async () => {
    const v = new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: ['a.example', HOST],
      fetch: fakeFetch(() => json(OK)),
    });

    expect(await v.verify('t', null, ACTION)).toBe('ok');
  });

  it('lista vazia → rejected sem chamar a Cloudflare, com warn de configuração', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = fakeFetch(() => json(OK));
    const v = new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: [],
      fetch: fetchSpy,
    });

    expect(await v.verify('t', null, ACTION)).toBe('rejected');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toEqual({
      level: 'warn',
      event: 'captcha.misconfigured',
      error: 'no_allowed_hostnames',
    });
  });

  it('lista só com espaços e vírgulas conta como vazia', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const v = new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: parseAllowedHostnames(' , ,'),
      fetch: fakeFetch(() => json(OK)),
    });

    expect(await v.verify('t', null, ACTION)).toBe('rejected');
  });

  it('hostname fora da lista loga warn só com o código (sem o hostname nem o token)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await verifier(fakeFetch(() => json({ ...OK, hostname: 'zzq.example' }))).verify(
      'zzq-token',
      null,
      ACTION,
    );

    const line = String(warn.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      level: 'warn',
      event: 'captcha.rejected',
      error: 'hostname_mismatch',
    });
    expect(line).not.toContain('zzq');
  });
});

describe('TurnstileVerifier: chave secreta de teste da Cloudflare', () => {
  // Resposta real da chave 1x0000000000000000000000000000000AA (conferida em 03/12/2026):
  // sem "action" e com hostname "example.com".
  const TESTING = {
    success: true,
    'error-codes': [],
    challenge_ts: '2026-12-03T22:03:43.338Z',
    hostname: 'example.com',
    metadata: { result_with_testing_key: true },
  };

  const testVerifier = (body: unknown, hosts = ['example.com']) =>
    new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: hosts,
      fetch: fakeFetch(() => json(body)),
    });

  it('sem action, com example.com na lista → ok (o dev local continua funcionando)', async () => {
    expect(await testVerifier(TESTING).verify('t', null, ACTION)).toBe('ok');
  });

  it('o hostname continua sendo conferido', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await testVerifier(TESTING, [HOST]).verify('t', null, ACTION)).toBe('rejected');
    vi.restoreAllMocks();
  });

  it('com action presente e diferente → rejected (a exceção vale só para action ausente)', async () => {
    const result = await testVerifier({ ...TESTING, action: 'login' }).verify('t', null, ACTION);

    expect(result).toBe('rejected');
  });

  it('result_with_testing_key diferente de true não libera a falta de action', async () => {
    const body = { ...TESTING, metadata: { result_with_testing_key: 'true' } };

    expect(await testVerifier(body).verify('t', null, ACTION)).toBe('rejected');
  });
});

describe('parseAllowedHostnames', () => {
  it.each([
    [undefined, []],
    ['', []],
    [' , ', []],
    ['docgen.com.br', ['docgen.com.br']],
    [' A.com , b.COM,,', ['a.com', 'b.com']],
  ])('%j → %j', (input, expected) => {
    expect(parseAllowedHostnames(input)).toEqual(expected);
  });
});

describe('TurnstileVerifier: pior caso da resposta da Cloudflare', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('success: false com ação e hostname certos → rejected', async () => {
    const body = { ...OK, success: false, 'error-codes': ['invalid-input-response'] };

    expect(await verifier(fakeFetch(() => json(body))).verify('t', null, ACTION)).toBe('rejected');
  });

  it.each([
    ['metadata ausente', { success: true, hostname: 'example.com' }],
    [
      'result_with_testing_key: false',
      { success: true, hostname: 'example.com', metadata: { result_with_testing_key: false } },
    ],
    ['result_with_testing_key ausente', { success: true, hostname: 'example.com', metadata: {} }],
    [
      'result_with_testing_key: "true"',
      { success: true, hostname: 'example.com', metadata: { result_with_testing_key: 'true' } },
    ],
    [
      'result_with_testing_key: 1',
      { success: true, hostname: 'example.com', metadata: { result_with_testing_key: 1 } },
    ],
    [
      'metadata como texto',
      { success: true, hostname: 'example.com', metadata: 'result_with_testing_key' },
    ],
    ['metadata como array', { success: true, hostname: 'example.com', metadata: [true] }],
    [
      'result_with_testing_key no nível de cima',
      { success: true, hostname: 'example.com', result_with_testing_key: true },
    ],
  ])('sem action e %s → rejected (só a chave de teste dispensa a action)', async (_, body) => {
    const v = new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: ['example.com'],
      fetch: fakeFetch(() => json(body)),
    });

    expect(await v.verify('t', null, ACTION)).toBe('rejected');
  });

  it('chave de teste com action null (não ausente) → rejected', async () => {
    const body = {
      success: true,
      hostname: 'example.com',
      action: null,
      metadata: { result_with_testing_key: true },
    };
    const v = new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: ['example.com'],
      fetch: fakeFetch(() => json(body)),
    });

    expect(await v.verify('t', null, ACTION)).toBe('rejected');
  });

  it.each([
    ['com porta', `${HOST}:443`],
    ['com ponto final', `${HOST}.`],
    ['com espaço em volta', ` ${HOST} `],
    ['com esquema', `https://${HOST}`],
    ['vazio', ''],
  ])('hostname %s na resposta → rejected (comparação exata)', async (_, hostname) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await verifier(fakeFetch(() => json({ ...OK, hostname }))).verify(
      't',
      null,
      ACTION,
    );

    expect(result).toBe('rejected');
  });

  it('hostname todo em maiúsculas na resposta → ok', async () => {
    const result = await verifier(
      fakeFetch(() => json({ ...OK, hostname: HOST.toUpperCase() })),
    ).verify('t', null, ACTION);

    expect(result).toBe('ok');
  });

  it('lista vinda da variável com espaços, vírgulas extras e maiúsculas aceita o hostname', async () => {
    const v = new TurnstileVerifier({
      environment: 'development',
      secretKey: SECRET,
      allowedHostnames: parseAllowedHostnames(` ,, outro.example ,  ${HOST.toUpperCase()} ,`),
      fetch: fakeFetch(() => json(OK)),
    });

    expect(await v.verify('t', null, ACTION)).toBe('ok');
  });

  it.each([
    ['vazio', ''],
    ['JSON cortado', '{"success": tr'],
    ['texto', 'ok'],
  ])('corpo %s com status 200 → unavailable', async (_, text) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await verifier(fakeFetch(() => new Response(text, { status: 200 }))).verify(
      't',
      null,
      ACTION,
    );

    expect(result).toBe('unavailable');
  });

  it('ação errada loga só o código, sem a ação recebida nem o token', async () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});

    await verifier(fakeFetch(() => json({ ...OK, action: 'zzq-acao' }))).verify(
      'zzq-token',
      null,
      ACTION,
    );

    const line = String(info.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      level: 'info',
      event: 'captcha.rejected',
      error: 'action_mismatch',
    });
    expect(line).not.toContain('zzq');
  });

  it('o segredo e o token não aparecem em nenhum log, em nenhum desfecho', async () => {
    const spies = (['log', 'warn', 'error'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const respostas: (() => Response | Promise<Response>)[] = [
      () => json(OK),
      () => json({ ...OK, action: 'outra' }),
      () => json({ ...OK, hostname: 'outro.example' }),
      () => json(OK, 500),
      () => new Response('x'),
      () => Promise.reject(new TypeError(`falha ${SECRET} zzq-token`)),
    ];

    for (const responder of respostas) {
      await verifier(fakeFetch(responder)).verify('zzq-token', '203.0.113.7', ACTION);
    }

    for (const spy of spies) {
      for (const call of spy.mock.calls) {
        expect(String(call[0])).not.toContain('zzq-token');
        expect(String(call[0])).not.toContain(SECRET);
        expect(String(call[0])).not.toContain('203.0.113.7');
      }
    }
  });
});

describe('parseAllowedHostnames: pior caso', () => {
  it.each([
    [',,,', []],
    ['\ta.com\t,\tb.com\t', ['a.com', 'b.com']],
    ['A.COM,a.com', ['a.com', 'a.com']],
  ])('%j → %j', (input, expected) => {
    expect(parseAllowedHostnames(input)).toEqual(expected);
  });
});

describe('parseAllowedHostnames: entradas inválidas', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['URL com esquema', 'https://docgen.com.br', []],
    ['com porta', 'localhost:4321', []],
    ['com caminho', 'docgen.com.br/recibo', []],
    ['mistura válida e inválida', 'a.com, https://b.com, c.com', ['a.com', 'c.com']],
  ])('%s → descarta e loga warn sem o valor', (_, input, expected) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(parseAllowedHostnames(input)).toEqual(expected);

    expect(warn).toHaveBeenCalledOnce();
    const line = String(warn.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      level: 'warn',
      event: 'captcha.misconfigured',
      error: 'invalid_hostname_entry',
    });
    expect(line).not.toContain('docgen');
    expect(line).not.toContain('b.com');
  });

  it('lista só com hostnames válidos não loga nada', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(parseAllowedHostnames('a.com,b.com')).toEqual(['a.com', 'b.com']);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('TurnstileVerifier: travas de ambiente', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const REAL_SECRET = '0x4AAAAAAAzzqFicticioNaoEReal000000';
  /** Resposta que a chave secreta de TESTE devolve: hostname example.com, sem action. */
  const TEST_RESULT = {
    success: true,
    hostname: 'example.com',
    metadata: { result_with_testing_key: true },
  };

  function build(environment: AppEnvironment, secretKey: string, body: unknown = OK) {
    const fetchSpy = fakeFetch(() => json(body));
    const v = new TurnstileVerifier({
      environment,
      secretKey,
      allowedHostnames: [HOST, 'example.com'],
      fetch: fetchSpy,
    });
    return { v, fetchSpy };
  }

  it.each([...TURNSTILE_TEST_SECRET_KEYS])(
    'produção com a chave de teste %s: erro de configuração (500), log error, sem rede',
    async (secret) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { v, fetchSpy } = build('production', secret);

      await expect(v.verify('token', null, ACTION)).rejects.toThrow('test key');

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
        level: 'error',
        event: 'config.test_credential',
        component: 'turnstile',
      });
      expect(String(error.mock.calls[0]?.[0])).not.toContain(secret);
    },
  );

  it.each(['staging', 'development'] as const)(
    '%s aceita a chave de teste (e a resposta de teste)',
    async (environment) => {
      const { v } = build(environment, SECRET, TEST_RESULT);

      expect(await v.verify('token', null, ACTION)).toBe('ok');
    },
  );

  it('produção com chave real: resposta com result_with_testing_key é recusada (log error)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { v } = build('production', REAL_SECRET, { ...TEST_RESULT, action: ACTION });

    expect(await v.verify('token', null, ACTION)).toBe('rejected');
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toEqual({
      level: 'error',
      event: 'captcha.rejected',
      error: 'testing_key_result',
    });
  });

  it('produção com chave real e resposta normal: ok', async () => {
    const { v } = build('production', REAL_SECRET);

    expect(await v.verify('token', null, ACTION)).toBe('ok');
  });

  it('ENVIRONMENT ausente = produção: recusa a chave de teste', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { v } = build(parseEnvironment(undefined), SECRET);

    await expect(v.verify('token', null, ACTION)).rejects.toThrow('test key');
  });
});
