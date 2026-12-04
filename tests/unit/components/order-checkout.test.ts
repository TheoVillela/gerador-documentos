import { describe, expect, it } from 'vitest';
import {
  checkoutFailure,
  deadlineText,
  isPaidStatus,
  MAX_POLLS,
  parseCheckoutResponse,
  POLL_GRACE_AFTER_EXPIRY_MS,
  shouldKeepPolling,
} from '../../../src/components/order/checkout';

const EXPIRES = '2026-12-04T15:30:00.000Z';
const OK_BODY = {
  status: 'awaiting_payment',
  priceCents: 990,
  pix: { copyPaste: '00020126FICTICIO6304ABCD', qrPngBase64: 'iVBORw0KGgo=', expiresAt: EXPIRES },
};

describe('parseCheckoutResponse', () => {
  it('lê copia e cola, QR e vencimento', () => {
    expect(parseCheckoutResponse(OK_BODY)).toEqual({
      copyPaste: '00020126FICTICIO6304ABCD',
      qrPngBase64: 'iVBORw0KGgo=',
      expiresAt: new Date(EXPIRES),
    });
  });

  it('QR null fica null', () => {
    const view = parseCheckoutResponse({ pix: { ...OK_BODY.pix, qrPngBase64: null } });
    expect(view?.qrPngBase64).toBeNull();
  });

  it.each(['"><script>', 'javascript:alert(1)', 'abc def'])(
    'QR que não é base64 (%s) é descartado, não vai para o src',
    (qr) => {
      const view = parseCheckoutResponse({ pix: { ...OK_BODY.pix, qrPngBase64: qr } });
      expect(view?.qrPngBase64).toBeNull();
    },
  );

  it.each([
    ['null', null],
    ['sem pix', { status: 'awaiting_payment' }],
    ['copyPaste vazio', { pix: { ...OK_BODY.pix, copyPaste: '' } }],
    ['copyPaste com quebra de linha', { pix: { ...OK_BODY.pix, copyPaste: 'a\nb' } }],
    ['expiresAt inválido', { pix: { ...OK_BODY.pix, expiresAt: 'amanhã' } }],
    ['expiresAt número', { pix: { ...OK_BODY.pix, expiresAt: 123 } }],
  ])('fora do formato (%s) → null', (_caso, body) => {
    expect(parseCheckoutResponse(body)).toBeNull();
  });
});

describe('checkoutFailure', () => {
  it.each([
    [404, 'not_found', 'not_found'],
    [409, 'already_paid', 'already_paid'],
    [422, 'invalid_email', 'email'],
    [403, 'captcha_failed', 'retry'],
    [503, 'captcha_unavailable', 'retry'],
    [502, 'payment_provider_unavailable', 'retry'],
    [500, 'internal_error', 'retry'],
    [400, 'invalid_request', 'retry'],
    [413, 'payload_too_large', 'retry'],
  ])('%i %s → %s', (status, code, kind) => {
    expect(checkoutFailure(status, code).kind).toBe(kind);
  });

  it('mensagens diferentes para captcha e gateway', () => {
    const captcha = checkoutFailure(403, 'captcha_failed');
    const gateway = checkoutFailure(502, 'payment_provider_unavailable');
    expect(captcha.kind === 'retry' && captcha.message).toContain('robô');
    expect(gateway.kind === 'retry' && gateway.message).toContain('Pix');
  });
});

describe('prazo do Pix', () => {
  it('deadlineText diz a hora absoluta, sem contagem que congela', () => {
    const text = deadlineText(new Date(EXPIRES));
    expect(text).toMatch(/^O código vale até \d{2}:\d{2}\.$/);
    expect(text).not.toContain('min');
  });

  it('deadlineText usa a hora local do aparelho', () => {
    const expires = new Date(2026, 11, 4, 15, 30);
    expect(deadlineText(expires)).toBe('O código vale até 15:30.');
  });
});

describe('shouldKeepPolling', () => {
  const expires = new Date(EXPIRES);

  it('consulta enquanto o Pix vale', () => {
    expect(shouldKeepPolling(expires, new Date('2026-12-04T15:10:00Z'), 10)).toBe(true);
  });

  it('continua um pouco depois do vencimento (quem pagou no último minuto)', () => {
    const justAfter = new Date(expires.getTime() + POLL_GRACE_AFTER_EXPIRY_MS - 1);
    expect(shouldKeepPolling(expires, justAfter, 10)).toBe(true);
  });

  it('para depois do vencimento + folga', () => {
    const after = new Date(expires.getTime() + POLL_GRACE_AFTER_EXPIRY_MS);
    expect(shouldKeepPolling(expires, after, 10)).toBe(false);
  });

  it('para no teto de consultas', () => {
    expect(shouldKeepPolling(expires, new Date('2026-12-04T15:10:00Z'), MAX_POLLS)).toBe(false);
  });
});

describe('isPaidStatus', () => {
  it.each([
    ['paid', true],
    ['delivered', true],
    ['awaiting_payment', false],
    ['draft', false],
    ['expired', false],
  ])('%s → %s', (status, paid) => {
    expect(isPaidStatus(status)).toBe(paid);
  });
});
