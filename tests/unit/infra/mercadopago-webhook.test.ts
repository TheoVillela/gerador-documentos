import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { PaymentProvider } from '../../../src/domain/payments/provider';
import {
  buildManifest,
  parseSignatureHeader,
  SIGNATURE_TOLERANCE_MS,
  verifyMercadoPagoSignature,
} from '../../../src/infra/payments/mercadopago-webhook';
import { MercadoPagoProvider } from '../../../src/infra/payments/mercadopago';

// Segredo e ids fictícios.
const SECRET = 'segredo-ficticio-do-webhook';
const ORDER_ID = 'ORD01JFICTICIO000000000000';
const REQUEST_ID = 'b1c2d3e4-0000-4000-8000-ficticio00001';
const AGORA = new Date('2026-12-04T15:00:00.000Z');
const TS = String(Math.floor(AGORA.getTime() / 1000));
const URL_BASE = 'https://docgen.test/api/webhooks/pix';

/** HMAC calculado por uma implementação independente (node:crypto), não pela do código. */
function hmac(manifest: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(manifest).digest('hex');
}

function request(opts: {
  dataId?: string | null;
  ts?: string;
  requestId?: string | null;
  v1?: string;
  manifestId?: string;
  signature?: string;
}) {
  const dataId = opts.dataId === undefined ? ORDER_ID : opts.dataId;
  const ts = opts.ts ?? TS;
  const requestId = opts.requestId === undefined ? REQUEST_ID : opts.requestId;
  const v1 = opts.v1 ?? hmac(buildManifest(opts.manifestId ?? dataId ?? '', requestId, ts));
  const headers: Record<string, string> = {
    'x-signature': opts.signature ?? `ts=${ts},v1=${v1}`,
  };
  if (requestId !== null) headers['x-request-id'] = requestId;
  const url = dataId === null ? URL_BASE : `${URL_BASE}?data.id=${dataId}&type=order`;
  return { url, headers };
}

describe('manifest', () => {
  it('tem o formato do SDK oficial, com ; no fim', () => {
    expect(buildManifest('ORD123', 'abc', '1704908010')).toBe(
      'id:ORD123;request-id:abc;ts:1704908010;',
    );
  });

  it('omite o request-id ausente', () => {
    expect(buildManifest('ORD123', null, '1704908010')).toBe('id:ORD123;ts:1704908010;');
  });

  it('vetor conhecido: HMAC do manifest de exemplo', async () => {
    const manifest = 'id:ORD123;request-id:abc;ts:1704908010;';
    const v1 = hmac(manifest);
    const ok = await verifyMercadoPagoSignature(
      {
        url: `${URL_BASE}?data.id=ORD123`,
        headers: { 'x-signature': `ts=1704908010,v1=${v1}`, 'x-request-id': 'abc' },
      },
      SECRET,
      new Date(1704908010 * 1000),
    );
    expect(ok).toEqual({ ok: true, providerRef: 'ORD123' });
  });
});

describe('parseSignatureHeader', () => {
  const v1 = 'a'.repeat(64);

  it('lê ts e v1, com espaços e chaves em maiúsculas', () => {
    expect(parseSignatureHeader(` TS=123 , V1=${v1} `)).toEqual({ ts: '123', v1 });
  });

  it.each([
    ['vazio', ''],
    ['sem v1', 'ts=123'],
    ['sem ts', `v1=${v1}`],
    ['ts não numérico', `ts=abc,v1=${v1}`],
    ['v1 curto', `ts=123,v1=${'a'.repeat(63)}`],
    ['v1 longo', `ts=123,v1=${'a'.repeat(65)}`],
    ['v1 com não-hex', `ts=123,v1=${'g'.repeat(64)}`],
    ['v1 em maiúsculas', `ts=123,v1=${'A'.repeat(64)}`],
    ['cabeçalho enorme', `ts=123,v1=${v1},x=${'y'.repeat(600)}`],
    ['sem =', 'lixo'],
  ])('%s → null', (_, header) => {
    expect(parseSignatureHeader(header)).toBeNull();
  });
});

describe('verifyMercadoPagoSignature', () => {
  const verify = (req: ReturnType<typeof request>, now = AGORA, secret = SECRET) =>
    verifyMercadoPagoSignature(req, secret, now);
  const OK = { ok: true, providerRef: ORDER_ID };
  const no = (reason: string) => ({ ok: false, reason });

  it('assinatura certa → devolve o data.id', async () => {
    expect(await verify(request({}))).toEqual(OK);
  });

  it('manifest sem request-id (cabeçalho ausente)', async () => {
    expect(await verify(request({ requestId: null }))).toEqual(OK);
  });

  it('aceita o manifest com o data.id em minúsculas e devolve o id como veio', async () => {
    expect(await verify(request({ manifestId: ORDER_ID.toLowerCase() }))).toEqual(OK);
  });

  it('segredo errado → bad_hmac', async () => {
    expect(await verify(request({}), AGORA, 'outro-segredo')).toEqual(no('bad_hmac'));
  });

  it('segredo vazio → secret_missing', async () => {
    expect(await verify(request({}), AGORA, '')).toEqual(no('secret_missing'));
  });

  it('data.id trocado depois de assinar → bad_hmac', async () => {
    const req = request({});
    expect(await verify({ ...req, url: `${URL_BASE}?data.id=ORDOUTRA&type=order` })).toEqual(
      no('bad_hmac'),
    );
  });

  it('request-id trocado depois de assinar → bad_hmac', async () => {
    const req = request({});
    expect(await verify({ ...req, headers: { ...req.headers, 'x-request-id': 'outro' } })).toEqual(
      no('bad_hmac'),
    );
  });

  it('ts trocado depois de assinar → bad_hmac', async () => {
    const req = request({});
    const v1 = req.headers['x-signature'].split('v1=')[1];
    const ts = String(Number(TS) + 1);
    expect(
      await verify({ ...req, headers: { ...req.headers, 'x-signature': `ts=${ts},v1=${v1}` } }),
    ).toEqual(no('bad_hmac'));
  });

  it('um bit diferente na assinatura → bad_hmac', async () => {
    const req = request({});
    const v1 = req.headers['x-signature'].split('v1=')[1];
    const flipped = (v1[0] === '0' ? '1' : '0') + v1.slice(1);
    expect(await verify(request({ v1: flipped }))).toEqual(no('bad_hmac'));
  });

  it.each([
    ['5 min no passado: aceita', -SIGNATURE_TOLERANCE_MS, OK],
    ['5 min no futuro: aceita', SIGNATURE_TOLERANCE_MS, OK],
    ['5 min e 1 s no passado: recusa', -SIGNATURE_TOLERANCE_MS - 1000, no('stale_ts')],
    ['5 min e 1 s no futuro: recusa', SIGNATURE_TOLERANCE_MS + 1000, no('stale_ts')],
    ['um dia atrás: recusa', -24 * 60 * 60 * 1000, no('stale_ts')],
  ])('ts %s', async (_, offsetMs, esperado) => {
    const ts = String((AGORA.getTime() + offsetMs) / 1000);
    expect(await verify(request({ ts }))).toEqual(esperado);
  });

  it('ts em milissegundos (13 dígitos, formato inesperado) → bad_format', async () => {
    expect(await verify(request({ ts: String(AGORA.getTime()) }))).toEqual(no('bad_format'));
  });

  it.each([
    ['sem data.id', { dataId: null }],
    ['data.id com caracteres fora do formato', { dataId: '..%2Fv1' }],
    ['data.id vazio', { dataId: '' }],
    ['cabeçalho malformado', { signature: 'isso nao e uma assinatura' }],
    ['v1 de tamanho errado', { v1: 'abcd' }],
    ['v1 não hex', { v1: 'z'.repeat(64) }],
    ['request-id enorme', { requestId: 'r'.repeat(300) }],
  ])('%s → bad_format, sem exceção', async (_, opts) => {
    await expect(verify(request(opts))).resolves.toEqual(no('bad_format'));
  });

  it('sem x-signature → bad_format', async () => {
    await expect(
      verifyMercadoPagoSignature(
        { url: `${URL_BASE}?data.id=${ORDER_ID}`, headers: {} },
        SECRET,
        AGORA,
      ),
    ).resolves.toEqual(no('bad_format'));
  });

  it('URL inválida → bad_format', async () => {
    await expect(
      verifyMercadoPagoSignature({ url: 'não é url', headers: {} }, SECRET, AGORA),
    ).resolves.toEqual(no('bad_format'));
  });
});

describe('MercadoPagoProvider.verifyWebhook', () => {
  function provider(webhookSecret: string | undefined) {
    const port: PaymentProvider = new MercadoPagoProvider({
      environment: 'development',
      accessToken: 'TEST-ficticio',
      webhookSecret,
      fetch: async () => {
        throw new Error('verifyWebhook não chama a rede');
      },
      now: () => AGORA,
    });
    return port;
  }

  it('assinatura certa → { ok, providerRef: data.id }', async () => {
    const result = await provider(SECRET).verifyWebhook({ ...request({}), rawBody: '{}' });
    expect(result).toEqual({ ok: true, providerRef: ORDER_ID });
  });

  it('assinatura errada → bad_hmac', async () => {
    const result = await provider(SECRET).verifyWebhook({
      ...request({ v1: 'f'.repeat(64) }),
      rawBody: '{}',
    });
    expect(result).toEqual({ ok: false, reason: 'bad_hmac' });
  });

  it.each([undefined, ''])('sem segredo (%s) recusa tudo com secret_missing', async (s) => {
    const result = await provider(s).verifyWebhook({ ...request({}), rawBody: '{}' });
    expect(result).toEqual({ ok: false, reason: 'secret_missing' });
  });
});
