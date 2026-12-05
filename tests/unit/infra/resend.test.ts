import { describe, expect, it, vi } from 'vitest';
import { buildEmailConfig } from '../../../src/api/deps';
import type { EmailMessage } from '../../../src/domain/ports';
import { EmailSendError, ResendMailer } from '../../../src/infra/email/resend';
import { parseSiteUrl } from '../../../src/infra/site-url';

// Dados fictícios: chave inventada, e-mail em example.com.
const API_KEY = 're_zzqficticio_0000000000';
const FROM = 'DocGen <onboarding@resend.dev>';
const MESSAGE: EmailMessage = {
  to: 'zzq.ficticio@example.com',
  subject: 'Pagamento confirmado: o link do seu documento DocGen',
  text: 'texto',
  html: '<p>html</p>',
  idempotencyKey: 'order-link/pedido-1',
};

type FetchArgs = Parameters<typeof fetch>;

function fakeFetch(respond: () => Response | Promise<Response>) {
  return vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => respond());
}

function mailer(fetchFn: typeof fetch, apiKey = API_KEY) {
  return new ResendMailer({ apiKey, from: FROM, fetch: fetchFn, timeoutMs: 50 });
}

async function sendError(promise: Promise<unknown>): Promise<EmailSendError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof EmailSendError) return err;
    throw err;
  }
  throw new Error('esperava EmailSendError');
}

describe('ResendMailer', () => {
  it('POST em /emails com Bearer, JSON, Idempotency-Key e timeout', async () => {
    const fetchFn = fakeFetch(() => Response.json({ id: 'msg-1' }));

    await mailer(fetchFn).send(MESSAGE);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      authorization: `Bearer ${API_KEY}`,
      'content-type': 'application/json',
      accept: 'application/json',
      'idempotency-key': 'order-link/pedido-1',
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({
      from: FROM,
      to: ['zzq.ficticio@example.com'],
      subject: MESSAGE.subject,
      html: MESSAGE.html,
      text: MESSAGE.text,
    });
  });

  it('sem chave de idempotência, não manda o cabeçalho', async () => {
    const fetchFn = fakeFetch(() => Response.json({ id: 'msg-1' }));

    await mailer(fetchFn).send({ ...MESSAGE, idempotencyKey: undefined });

    const headers = fetchFn.mock.calls[0]?.[1]?.headers;
    expect(headers).not.toHaveProperty('idempotency-key');
  });

  it('chave de idempotência acima de 256 caracteres: config, sem chamar a rede', async () => {
    const fetchFn = fakeFetch(() => Response.json({}));

    const err = await sendError(
      mailer(fetchFn).send({ ...MESSAGE, idempotencyKey: 'x'.repeat(257) }),
    );

    expect(err.code).toBe('config');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sem chave da API: config, sem chamar a rede', async () => {
    const fetchFn = fakeFetch(() => Response.json({}));

    const err = await sendError(mailer(fetchFn, '').send(MESSAGE));

    expect(err.code).toBe('config');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 409, 422, 429, 500])(
    'HTTP %i: http_error com o status, sem o corpo da resposta na mensagem',
    async (status) => {
      const body = JSON.stringify({ message: 'zzq.ficticio@example.com is invalid' });
      const fetchFn = fakeFetch(() => new Response(body, { status }));

      const err = await sendError(mailer(fetchFn).send(MESSAGE));

      expect(err.code).toBe('http_error');
      expect(err.httpStatus).toBe(status);
      expect(err.name).toBe('EmailSendError');
      expect(err.message).not.toContain('zzq');
    },
  );

  it('erro de rede: network, sem a mensagem original', async () => {
    const fetchFn = vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => {
      throw new TypeError('connect failed to zzq.ficticio@example.com');
    });

    const err = await sendError(mailer(fetchFn).send(MESSAGE));

    expect(err.code).toBe('network');
    expect(err.httpStatus).toBeNull();
    expect(err.message).not.toContain('zzq');
  });

  it('timeout de verdade (o fetch respeita o signal): timeout', async () => {
    const fetchFn = vi.fn<(...args: FetchArgs) => Promise<Response>>(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );

    const err = await sendError(mailer(fetchFn).send(MESSAGE));

    expect(err.code).toBe('timeout');
  });

  it('construir sem chave não lança (não derruba as outras rotas)', () => {
    expect(() => new ResendMailer({ apiKey: '', from: FROM })).not.toThrow();
  });
});

describe('parseSiteUrl', () => {
  it.each([
    ['https://docgen.example', 'https://docgen.example'],
    ['https://docgen.example/', 'https://docgen.example'],
    ['https://staging.docgen.workers.dev', 'https://staging.docgen.workers.dev'],
    ['http://localhost:4321', 'http://localhost:4321'],
    ['http://127.0.0.1:4321/', 'http://127.0.0.1:4321'],
  ])('%s → %s', (input, expected) => {
    expect(parseSiteUrl(input)).toBe(expected);
  });

  it.each([
    undefined,
    '',
    'docgen.example',
    'http://docgen.example',
    'ftp://docgen.example',
    'javascript:alert(1)',
    'https://docgen.example/pedido',
    'https://docgen.example/?x=1',
    'https://docgen.example/#x',
    'https://user:pass@docgen.example',
  ])('%s → null', (input) => {
    expect(parseSiteUrl(input)).toBeNull();
  });
});

describe('buildEmailConfig', () => {
  const env = { RESEND_API_KEY: API_KEY, SITE_URL: 'https://docgen.example', EMAIL_FROM: FROM };

  it('tudo certo: ligado, com a origem normalizada', () => {
    const config = buildEmailConfig({ ...env, SITE_URL: 'https://docgen.example/' });

    expect(config.enabled).toBe(true);
    if (config.enabled) {
      expect(config.siteUrl).toBe('https://docgen.example');
      expect(config.mailer).toBeInstanceOf(ResendMailer);
    }
  });

  it('sem chave: desligado com api_key_missing (mesmo sem SITE_URL, como no dev)', () => {
    expect(buildEmailConfig({ ...env, RESEND_API_KEY: '', SITE_URL: '' })).toEqual({
      enabled: false,
      reason: 'api_key_missing',
    });
  });

  it('SITE_URL em http fora de localhost: desligado com site_url_invalid', () => {
    expect(buildEmailConfig({ ...env, SITE_URL: 'http://docgen.example' })).toEqual({
      enabled: false,
      reason: 'site_url_invalid',
    });
  });

  it('sem remetente: desligado com sender_missing', () => {
    expect(buildEmailConfig({ ...env, EMAIL_FROM: '' })).toEqual({
      enabled: false,
      reason: 'sender_missing',
    });
  });
});

describe('ResendMailer: falhas não vazam a chave nem a resposta', () => {
  /** Tudo o que um log ou um catch genérico poderia mostrar do erro. */
  function everythingAbout(err: EmailSendError): string {
    return [err.message, String(err), JSON.stringify(err), err.stack ?? ''].join('\n');
  }

  const leakyBody = JSON.stringify({
    message: `invalid key ${API_KEY} for zzq.ficticio@example.com`,
  });

  it.each([400, 401, 403, 404, 422, 429, 500, 502, 503, 504])(
    'HTTP %i: o erro não tem a chave da API, o destinatário nem o corpo da resposta',
    async (status) => {
      const fetchFn = fakeFetch(() => new Response(leakyBody, { status }));

      const err = await sendError(mailer(fetchFn).send(MESSAGE));

      expect(err).toMatchObject({ code: 'http_error', httpStatus: status });
      const all = everythingAbout(err);
      expect(all).not.toContain(API_KEY);
      expect(all).not.toContain('zzq');
      expect(all).not.toContain('invalid key');
    },
  );

  it('erro de rede que cita a chave: o erro tipado não carrega a mensagem original', async () => {
    const fetchFn = vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => {
      throw new TypeError(`fetch failed (Authorization: Bearer ${API_KEY})`);
    });

    const err = await sendError(mailer(fetchFn).send(MESSAGE));

    expect(err.code).toBe('network');
    expect(err.cause).toBeUndefined();
    expect(everythingAbout(err)).not.toContain(API_KEY);
  });

  it.each(['TimeoutError', 'AbortError'])('rejeição com %s vira timeout', async (name) => {
    const fetchFn = vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => {
      throw new DOMException(`aborted ${API_KEY}`, name);
    });

    const err = await sendError(mailer(fetchFn).send(MESSAGE));

    expect(err.code).toBe('timeout');
    expect(everythingAbout(err)).not.toContain(API_KEY);
  });

  it('fetch rejeita com algo que não é Error: network', async () => {
    const fetchFn = vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => {
      throw Object.assign(Object.create(null), { reason: 'objeto solto' });
    });

    const err = await sendError(mailer(fetchFn).send(MESSAGE));

    expect(err.code).toBe('network');
  });

  it('sem remetente: config, sem chamar a rede', async () => {
    const fetchFn = fakeFetch(() => Response.json({}));

    const err = await sendError(
      new ResendMailer({ apiKey: API_KEY, from: '', fetch: fetchFn }).send(MESSAGE),
    );

    expect(err.code).toBe('config');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('chave de idempotência com exatamente 256 caracteres ainda é aceita', async () => {
    const fetchFn = fakeFetch(() => Response.json({ id: 'msg-1' }));

    await mailer(fetchFn).send({ ...MESSAGE, idempotencyKey: 'x'.repeat(256) });

    expect(fetchFn.mock.calls[0]?.[1]?.headers).toHaveProperty('idempotency-key', 'x'.repeat(256));
  });
});

describe('parseSiteUrl: casos de borda', () => {
  it.each([
    ['http://[::1]:4321', 'http://[::1]:4321'],
    ['HTTPS://DocGen.Example', 'https://docgen.example'],
    ['https://docgen.example:8443', 'https://docgen.example:8443'],
    ['https://docgen.example:443/', 'https://docgen.example'],
  ])('%s → %s', (input, expected) => {
    expect(parseSiteUrl(input)).toBe(expected);
  });

  it.each([
    'http://localhost.zzq-atacante.example',
    'http://127.0.0.2:4321',
    'http://0.0.0.0:4321',
    'https://docgen.example/pedido/',
    'https://docgen.example//',
    'https://user@docgen.example',
    'data:text/html,<b>x</b>',
    'https://',
  ])('%s → null', (input) => {
    expect(parseSiteUrl(input)).toBeNull();
  });
});

describe('buildEmailConfig: SITE_URL com caminho ou inválida', () => {
  it.each(['https://docgen.example/app', 'http://docgen.example', 'lixo', undefined])(
    'SITE_URL %s: desligado com site_url_invalid, sem lançar',
    (siteUrl) => {
      expect(
        buildEmailConfig({ RESEND_API_KEY: API_KEY, SITE_URL: siteUrl, EMAIL_FROM: FROM }),
      ).toEqual({ enabled: false, reason: 'site_url_invalid' });
    },
  );

  it('sem RESEND_API_KEY ganha das outras falhas (o motivo no dev é a chave)', () => {
    expect(buildEmailConfig({ SITE_URL: 'http://docgen.example', EMAIL_FROM: '' })).toEqual({
      enabled: false,
      reason: 'api_key_missing',
    });
  });
});
