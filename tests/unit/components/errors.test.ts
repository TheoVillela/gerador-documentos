import { describe, expect, it } from 'vitest';
import {
  interpretCreateOrderResponse,
  serverFieldErrors,
  SUBMIT_MESSAGES,
  validateForm,
} from '../../../src/components/form/errors';
import { isValidTokenFormat } from '../../../src/domain/token';
import { templates } from '../../../src/templates';
import { reciboFormData } from '../../helpers/order-fixtures';

const recibo = (() => {
  const t = templates.latest('recibo');
  if (!t) throw new Error('recibo não registrado');
  return t;
})();
const known = new Set(recibo.fields.map((f) => f.name));
const TOKEN = 'A'.repeat(43);

describe('validateForm', () => {
  it('formulário válido → nenhum erro', () => {
    expect(validateForm(recibo.schema, known, reciboFormData())).toEqual({});
  });

  it('um erro por campo, com a mesma mensagem do servidor', () => {
    const errors = validateForm(
      recibo.schema,
      known,
      reciboFormData({ payerName: undefined, receiverDocument: '111.111.111-11' }),
    );

    expect(errors).toEqual({
      payerName: 'Campo obrigatório.',
      receiverDocument: 'CPF ou CNPJ inválido.',
    });
  });

  it('chave desconhecida não vira erro de campo (o nome dela pode ser dado pessoal)', () => {
    const errors = validateForm(recibo.schema, known, reciboFormData({ 'Fulano 123': 'x' }));

    expect(errors).toEqual({});
  });
});

describe('serverFieldErrors', () => {
  it('lê o 422 invalid_form campo a campo', () => {
    const body = {
      error: 'invalid_form',
      fields: [
        { path: 'payerName', message: 'Campo obrigatório.' },
        { path: 'amount', message: 'Valor inválido.' },
      ],
    };

    expect(serverFieldErrors(body, known)).toEqual({
      payerName: 'Campo obrigatório.',
      amount: 'Valor inválido.',
    });
  });

  it.each([
    ['campo desconhecido', { path: 'inventado', message: 'x' }],
    ['path não-string', { path: 1, message: 'x' }],
    ['message não-string', { path: 'payerName', message: { html: '<b>' } }],
    ['item nulo', null],
    ['__proto__', { path: '__proto__', message: 'x' }],
  ])('ignora %s', (_, item) => {
    expect(serverFieldErrors({ error: 'invalid_form', fields: [item] }, known)).toEqual({});
  });

  it('fica com o primeiro erro de cada campo', () => {
    const body = {
      error: 'invalid_form',
      fields: [
        { path: 'city', message: 'primeiro' },
        { path: 'city', message: 'segundo' },
      ],
    };

    expect(serverFieldErrors(body, known)).toEqual({ city: 'primeiro' });
  });

  it.each([null, 'x', [], { error: 'captcha_failed' }, { error: 'invalid_form', fields: 'x' }])(
    'corpo fora do formato %j → nenhum erro',
    (body) => {
      expect(serverFieldErrors(body, known)).toEqual({});
    },
  );
});

describe('interpretCreateOrderResponse', () => {
  const interpret = (status: number, body: unknown) =>
    interpretCreateOrderResponse(status, body, known, isValidTokenFormat);

  it('201 com token válido → created', () => {
    expect(interpret(201, { token: TOKEN })).toEqual({ kind: 'created', token: TOKEN });
  });

  it('201 com token fora do formato → erro genérico (não navega para URL montada com lixo)', () => {
    expect(interpret(201, { token: '../../evil' })).toEqual({
      kind: 'error',
      message: SUBMIT_MESSAGES.generic,
      resetCaptcha: true,
    });
  });

  it('422 invalid_form → erros por campo, sem resetar o captcha (ele nem foi conferido)', () => {
    const body = {
      error: 'invalid_form',
      fields: [{ path: 'city', message: 'Campo obrigatório.' }],
    };

    expect(interpret(422, body)).toEqual({
      kind: 'invalid',
      fields: { city: 'Campo obrigatório.' },
    });
  });

  it('422 invalid_form sem campo conhecido → erro genérico', () => {
    expect(interpret(422, { error: 'invalid_form', fields: [] })).toMatchObject({
      kind: 'error',
      message: SUBMIT_MESSAGES.generic,
    });
  });

  it('403 captcha_failed → mensagem do robô e reset do widget', () => {
    expect(interpret(403, { error: 'captcha_failed' })).toEqual({
      kind: 'error',
      message: 'Não conseguimos confirmar que você não é um robô. Tente de novo.',
      resetCaptcha: true,
    });
  });

  it('503 → tente em instantes', () => {
    expect(interpret(503, { error: 'captcha_unavailable' })).toEqual({
      kind: 'error',
      message: SUBMIT_MESSAGES.unavailable,
      resetCaptcha: true,
    });
  });

  it.each([
    [400, { error: 'invalid_request' }],
    [413, { error: 'payload_too_large' }],
    [422, { error: 'unknown_template' }],
    [500, { error: 'internal_error' }],
    [500, null],
    [200, { token: TOKEN }],
  ])('%i %j → mensagem genérica', (status, body) => {
    expect(interpret(status, body)).toEqual({
      kind: 'error',
      message: SUBMIT_MESSAGES.generic,
      resetCaptcha: true,
    });
  });
});

describe('interpretCreateOrderResponse: pior caso', () => {
  const interpret = (status: number, body: unknown) =>
    interpretCreateOrderResponse(status, body, known, isValidTokenFormat);
  const generic = (resetCaptcha: boolean) => ({
    kind: 'error',
    message: SUBMIT_MESSAGES.generic,
    resetCaptcha,
  });

  it.each([
    [400, { error: 'invalid_json' }],
    [415, { error: 'unsupported_media_type' }],
    [413, null],
    [404, null],
    [429, null],
    [502, null],
  ])('%i %j → mensagem genérica com reset do captcha', (status, body) => {
    expect(interpret(status, body)).toEqual(generic(true));
  });

  it('422 invalid_form só com campos desconhecidos → genérico SEM reset (o captcha nem foi conferido)', () => {
    const body = {
      error: 'invalid_form',
      fields: [
        { path: 'inventado', message: 'x' },
        { path: 'constructor', message: 'y' },
      ],
    };

    expect(interpret(422, body)).toEqual(generic(false));
  });

  it('422 invalid_form com campos conhecidos e desconhecidos → só os conhecidos', () => {
    const body = {
      error: 'invalid_form',
      fields: [
        { path: 'inventado', message: 'x' },
        { path: 'amount', message: 'Valor inválido.' },
      ],
    };

    expect(interpret(422, body)).toEqual({
      kind: 'invalid',
      fields: { amount: 'Valor inválido.' },
    });
  });

  it('422 invalid_form sem a lista de campos → genérico sem reset', () => {
    expect(interpret(422, { error: 'invalid_form' })).toEqual(generic(false));
  });

  it('403 sem corpo JSON (ex.: bloqueio do WAF) → genérico, não a mensagem do robô', () => {
    expect(interpret(403, null)).toEqual(generic(true));
  });

  it('503 sem corpo JSON → "tente em instantes" com reset', () => {
    expect(interpret(503, null)).toEqual({
      kind: 'error',
      message: SUBMIT_MESSAGES.unavailable,
      resetCaptcha: true,
    });
  });

  it.each([
    ['sem corpo', null],
    ['token número', { token: 123 }],
    ['token vazio', { token: '' }],
    ['token com 44 caracteres', { token: 'A'.repeat(44) }],
    ['token em URL', { token: `https://evil.example/#${'A'.repeat(43)}` }],
    ['corpo array', [TOKEN]],
  ])('201 %s → genérico com reset (não navega)', (_, body) => {
    expect(interpret(201, body)).toEqual(generic(true));
  });

  it('201 com campos extras → só o token segue adiante', () => {
    expect(interpret(201, { token: TOKEN, redirect: '//evil.example' })).toEqual({
      kind: 'created',
      token: TOKEN,
    });
  });

  it('mensagem de erro nunca repete o corpo da resposta', () => {
    const body = { error: 'captcha_failed', message: '<img src=x onerror=alert(1)>' };

    const outcome = interpret(403, body);

    expect(Object.values(SUBMIT_MESSAGES)).toContain(
      outcome.kind === 'error' ? outcome.message : '',
    );
  });
});
