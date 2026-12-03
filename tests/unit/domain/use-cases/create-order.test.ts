import { describe, expect, it } from 'vitest';
import { computeExpiresAt } from '../../../../src/domain/orders';
import type { CaptchaResult } from '../../../../src/domain/ports';
import { hashToken, isValidTokenFormat } from '../../../../src/domain/token';
import {
  createOrder,
  type CreateOrderInput,
  type CreateOrderResult,
} from '../../../../src/domain/use-cases/create-order';
import { templates } from '../../../../src/templates';
import { FakeClock } from '../../helpers/fake-clock';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import {
  catalogoComDuasVersoes,
  CPF_PAGADOR_DIGITOS,
  CPF_RECEBEDOR_DIGITOS,
  FakeCaptcha,
  reciboFormData,
  reciboV2,
} from '../../../helpers/order-fixtures';

const AGORA = '2026-12-03T15:00:00.000Z';

function setup(captchaResult: CaptchaResult = 'ok') {
  const orders = new InMemoryOrderRepository();
  const captcha = new FakeCaptcha(captchaResult);
  const clock = new FakeClock(AGORA);
  return { orders, captcha, clock, deps: { orders, captcha, clock, templates } };
}

function input(overrides: Partial<CreateOrderInput> = {}): CreateOrderInput {
  return {
    templateId: 'recibo',
    formData: reciboFormData(),
    captchaToken: 'captcha-token-de-teste',
    remoteIp: '203.0.113.7', // faixa de documentação (RFC 5737)
    ...overrides,
  };
}

function expectOk(result: CreateOrderResult) {
  if (!result.ok) throw new Error(`esperava sucesso, veio ${result.error}`);
  return result;
}

function fieldsOf(result: CreateOrderResult) {
  if (result.ok || result.error !== 'invalid_form') {
    throw new Error('esperava invalid_form');
  }
  return result.fields;
}

describe('createOrder: caminho feliz', () => {
  it('devolve um token em formato válido e o id do pedido gravado', async () => {
    const { deps, orders } = setup();

    const result = expectOk(await createOrder(input(), deps));

    expect(isValidTokenFormat(result.token)).toBe(true);
    expect(orders.all().map((o) => o.id)).toEqual([result.orderId]);
  });

  it('grava no banco só o hash do token, nunca o token', async () => {
    const { deps, orders } = setup();

    const result = expectOk(await createOrder(input(), deps));

    const [order] = orders.all();
    expect(order.tokenHash).toBe(await hashToken(result.token));
    expect(JSON.stringify(order)).not.toContain(result.token);
  });

  it('cria o pedido em draft, sem e-mail e sem PDF', async () => {
    const { deps, orders } = setup();

    await createOrder(input(), deps);

    const [order] = orders.all();
    expect(order.status).toBe('draft');
    expect(order.email).toBeNull();
    expect(order.pdfKey).toBeNull();
  });

  it('grava os dados NORMALIZADOS pelo schema (CPF com máscara vira só dígitos)', async () => {
    const { deps, orders } = setup();

    await createOrder(input(), deps);

    const [order] = orders.all();
    expect(order.formData).toMatchObject({
      payerDocument: CPF_PAGADOR_DIGITOS,
      receiverDocument: CPF_RECEBEDOR_DIGITOS,
    });
  });

  it('grava a saída do schema, não o corpo bruto (espaços extras e opcional vazio somem)', async () => {
    const { deps, orders } = setup();
    const bruto = reciboFormData({ payerName: '  Zzqpagador Ficticio  ', payerDocument: '' });

    await createOrder(input({ formData: bruto }), deps);

    const [order] = orders.all();
    expect(order.formData).toEqual(templates.latest('recibo')!.schema.parse(bruto));
    expect(order.formData?.payerName).toBe('Zzqpagador Ficticio');
    expect(order.formData).not.toHaveProperty('payerDocument', '');
  });

  it('usa a versão e o preço da ÚLTIMA versão do template', async () => {
    const { deps, orders } = setup();

    await createOrder(input(), { ...deps, templates: catalogoComDuasVersoes() });

    const [order] = orders.all();
    expect(order.templateId).toBe('recibo');
    expect(order.templateVersion).toBe(reciboV2.meta.version);
    expect(order.priceCents).toBe(reciboV2.meta.priceCents);
  });

  it('usa o relógio injetado para createdAt e expiresAt (30 dias)', async () => {
    const { deps, orders } = setup();

    await createOrder(input(), deps);

    const [order] = orders.all();
    expect(order.createdAt).toEqual(new Date(AGORA));
    expect(order.expiresAt).toEqual(computeExpiresAt(new Date(AGORA)));
  });

  it('passa o token do captcha, o IP e a ação create_order para o verificador', async () => {
    const { deps, captcha } = setup();

    await createOrder(input({ captchaToken: 'tok-abc', remoteIp: '198.51.100.9' }), deps);

    expect(captcha.calls).toEqual([
      { token: 'tok-abc', remoteIp: '198.51.100.9', expectedAction: 'create_order' },
    ]);
  });

  it('aceita IP ausente (null) e repassa null ao verificador', async () => {
    const { deps, captcha } = setup();

    expectOk(await createOrder(input({ remoteIp: null }), deps));

    expect(captcha.calls[0].remoteIp).toBeNull();
  });

  it('dois pedidos iguais geram tokens e hashes diferentes', async () => {
    const { deps, orders } = setup();

    const a = expectOk(await createOrder(input(), deps));
    const b = expectOk(await createOrder(input(), deps));

    expect(a.token).not.toBe(b.token);
    expect(a.orderId).not.toBe(b.orderId);
    const [o1, o2] = orders.all();
    expect(o1.tokenHash).not.toBe(o2.tokenHash);
  });
});

describe('createOrder: template desconhecido', () => {
  it('devolve unknown_template, não grava nada e não chama o captcha', async () => {
    const { deps, orders, captcha } = setup();

    const result = await createOrder(input({ templateId: 'contrato-inexistente' }), deps);

    expect(result).toEqual({ ok: false, error: 'unknown_template' });
    expect(orders.all()).toEqual([]);
    expect(captcha.calls).toEqual([]);
  });
});

describe('createOrder: formulário inválido', () => {
  it('devolve invalid_form e não chama o captcha (o token do Turnstile é de uso único)', async () => {
    const { deps, orders, captcha } = setup();

    const result = await createOrder(input({ formData: reciboFormData({ payerName: '' }) }), deps);

    expect(fieldsOf(result)).toEqual([{ path: 'payerName', message: 'Campo obrigatório.' }]);
    expect(captcha.calls).toEqual([]);
    expect(orders.all()).toEqual([]);
  });

  it('recusa CPF com dígito verificador errado no campo certo', async () => {
    const { deps } = setup();

    const result = await createOrder(
      input({ formData: reciboFormData({ receiverDocument: '111.444.777-36' }) }),
      deps,
    );

    expect(fieldsOf(result)).toEqual([
      { path: 'receiverDocument', message: 'CPF ou CNPJ inválido.' },
    ]);
  });

  it('recusa data impossível (31 de fevereiro)', async () => {
    const { deps } = setup();

    const result = await createOrder(
      input({ formData: reciboFormData({ date: '2026-02-31' }) }),
      deps,
    );

    expect(fieldsOf(result).map((f) => f.path)).toEqual(['date']);
  });

  it('recusa valor zero e valor negativo', async () => {
    const { deps } = setup();

    for (const amount of [0, -100]) {
      const result = await createOrder(input({ formData: reciboFormData({ amount }) }), deps);
      expect(fieldsOf(result).map((f) => f.path)).toEqual(['amount']);
    }
  });

  it('recusa texto acima do tamanho máximo', async () => {
    const { deps } = setup();

    const result = await createOrder(
      input({ formData: reciboFormData({ city: 'a'.repeat(61) }) }),
      deps,
    );

    expect(fieldsOf(result)).toEqual([{ path: 'city', message: 'Use no máximo 60 caracteres.' }]);
  });

  it('devolve um só erro por campo, mesmo com vários campos inválidos', async () => {
    const { deps } = setup();

    const result = await createOrder(
      input({ formData: reciboFormData({ payerName: '', amount: 1.5, city: undefined }) }),
      deps,
    );

    const fields = fieldsOf(result);
    const paths = fields.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.sort()).toEqual(['amount', 'city', 'payerName']);
  });

  it('chave desconhecida não aparece nos erros (o nome da chave pode ser dado pessoal)', async () => {
    const { deps, captcha } = setup();
    const chaveComDado = 'cpf 529.982.247-25 da Zzqfulana';

    const result = await createOrder(
      input({ formData: { ...reciboFormData(), [chaveComDado]: 'x' } }),
      deps,
    );

    expect(fieldsOf(result)).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('Zzqfulana');
    expect(JSON.stringify(result)).not.toContain('529.982.247-25');
    expect(captcha.calls).toEqual([]);
  });

  it('chave desconhecida junto com campo inválido devolve só o campo conhecido', async () => {
    const { deps } = setup();

    const result = await createOrder(
      input({ formData: { ...reciboFormData({ city: '' }), extraZzq: 'x' } }),
      deps,
    );

    expect(fieldsOf(result).map((f) => f.path)).toEqual(['city']);
  });

  it.each([
    ['null', null],
    ['array', []],
    ['string', 'texto'],
    ['ausente', undefined],
  ])('formData %s devolve invalid_form sem campos', async (_, formData) => {
    const { deps, captcha } = setup();

    const result = await createOrder(input({ formData }), deps);

    expect(fieldsOf(result)).toEqual([]);
    expect(captcha.calls).toEqual([]);
  });
});

describe('createOrder: captcha', () => {
  it('captcha recusado devolve captcha_failed e não grava o pedido', async () => {
    const { deps, orders } = setup('rejected');

    const result = await createOrder(input(), deps);

    expect(result).toEqual({ ok: false, error: 'captcha_failed' });
    expect(orders.all()).toEqual([]);
  });

  it('captcha indisponível devolve captcha_unavailable (falha fechada) e não grava', async () => {
    const { deps, orders } = setup('unavailable');

    const result = await createOrder(input(), deps);

    expect(result).toEqual({ ok: false, error: 'captcha_unavailable' });
    expect(orders.all()).toEqual([]);
  });

  it('erro lançado pelo verificador propaga (vira 500 na rota)', async () => {
    const { deps } = setup();
    const quebrado = {
      verify: () => Promise.reject(new Error('TURNSTILE_SECRET_KEY is not configured')),
    };

    await expect(createOrder(input(), { ...deps, captcha: quebrado })).rejects.toThrow(
      'TURNSTILE_SECRET_KEY',
    );
  });
});

describe('createOrder: falha do repositório', () => {
  it('erro ao gravar propaga e nenhum token é devolvido', async () => {
    const { deps, orders } = setup();
    orders.failOnCreate = new Error('D1_ERROR: banco fora do ar');

    await expect(createOrder(input(), deps)).rejects.toThrow('D1_ERROR');
    expect(orders.all()).toEqual([]);
  });
});
