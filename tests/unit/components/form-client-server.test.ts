/**
 * Fluxo crítico "Formulários" pelo caminho do NAVEGADOR: texto da tela → máscara →
 * `toFormData` → schema do navegador (`loadClientSchema`) → `validateForm`.
 * Cada caso confere a mensagem esperada E que a rota de verdade (`POST /api/orders`,
 * com JSON no meio) devolve exatamente o mesmo erro no 422 — lido pelo mesmo
 * `interpretCreateOrderResponse` que a tela usa.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { MAX_BODY_BYTES } from '../../../src/api/orders';
import {
  interpretCreateOrderResponse,
  SUBMIT_MESSAGES,
  validateForm,
  type FieldErrorMap,
} from '../../../src/components/form/errors';
import { toFormData, type FormValues } from '../../../src/components/form/form-data';
import { maskFor } from '../../../src/components/form/mask';
import { formatMoneyOnBlur, sanitizeMoneyInput } from '../../../src/components/form/money';
import { loadClientSchema } from '../../../src/components/form/schemas';
import type { CaptchaResult, FileStorage, PaymentRepository } from '../../../src/domain/ports';
import { isValidTokenFormat } from '../../../src/domain/token';
import type { FieldMeta } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import { FakeCaptcha } from '../../helpers/order-fixtures';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';

function setup(captchaResult: CaptchaResult = 'ok') {
  const captcha = new FakeCaptcha(captchaResult);
  const deps: Deps = {
    orders: new InMemoryOrderRepository(),
    payments: {} as PaymentRepository,
    paymentProvider: new FakePaymentProvider(),
    files: {} as FileStorage,
    clock: new FakeClock('2026-12-03T15:00:00.000Z'),
    captcha,
    templates,
    email: { enabled: false, reason: 'api_key_missing' },
    rateLimiters: allowAllRateLimiters(),
    healthChecks: {},
  };
  return { api: createApi(() => deps), captcha };
}

function templateOf(id: string) {
  const t = templates.latest(id);
  if (!t) throw new Error(`${id} não registrado`);
  const metas = t.fields.map((f) => f.meta);
  return { metas, known: new Set(metas.map((f) => f.name)) };
}

/** O que a tela faz ao digitar/colar (`setValue`) e ao sair do campo (`onBlur`). */
function typeInto(field: FieldMeta, raw: string): string {
  const mask = maskFor(field);
  if (mask) return mask(raw);
  if (field.kind === 'money') return formatMoneyOnBlur(sanitizeMoneyInput(raw));
  return raw;
}

function typeAll(metas: readonly FieldMeta[], raw: FormValues): FormValues {
  return Object.fromEntries(
    Object.entries(raw).map(([name, value]) => {
      const field = metas.find((f) => f.name === name);
      return [name, field ? typeInto(field, value) : value];
    }),
  );
}

/** Erros que a tela mostra ANTES de enviar. */
async function clientErrors(templateId: string, values: FormValues): Promise<FieldErrorMap> {
  const { metas, known } = templateOf(templateId);
  const schema = await loadClientSchema(templateId);
  if (!schema) throw new Error('sem schema no navegador');
  return validateForm(schema, known, toFormData(metas, values));
}

/** Erros que a tela mostraria se o mesmo formulário chegasse ao servidor. */
async function serverErrors(templateId: string, values: FormValues): Promise<FieldErrorMap> {
  const { metas, known } = templateOf(templateId);
  const { api } = setup();
  const res = await api.request('/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      templateId,
      formData: toFormData(metas, values),
      captchaToken: 'captcha-de-teste',
    }),
  });
  const outcome = interpretCreateOrderResponse(
    res.status,
    await res.json(),
    known,
    isValidTokenFormat,
  );
  if (outcome.kind === 'created') return {};
  if (outcome.kind === 'invalid') return outcome.fields;
  throw new Error(`resposta inesperada ${res.status}: ${outcome.message}`);
}

/** Recibo como a pessoa digita na tela (texto). Dados fictícios; CPFs com dígito válido. */
const RECIBO_TELA: FormValues = {
  payerName: 'Zzqpagador Ficticio',
  payerDocument: '52998224725',
  receiverName: 'Zzqrecebedora Inventada',
  receiverDocument: '11144477735',
  amount: '1500',
  description: 'aluguel de dezembro do imóvel fictício',
  paymentMethod: 'pix',
  city: 'Zzqcidade',
  date: '2026-12-03',
};

const recibo = templateOf('recibo');

/** Nome curto para o relatório do teste (entradas longas viram "a × 121"). */
const label = (raw: string) =>
  raw.length > 30 ? `${JSON.stringify(raw[0])} × ${raw.length}` : JSON.stringify(raw);

// A rota loga o código da recusa (sem dados): silencia para o relatório ficar legível.
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('recibo preenchido certo', () => {
  it('passa na tela e o servidor cria o pedido (201)', async () => {
    const values = typeAll(recibo.metas, RECIBO_TELA);

    expect(await clientErrors('recibo', values)).toEqual({});
    expect(await serverErrors('recibo', values)).toEqual({});
  });
});

/**
 * [campo, texto digitado/colado, mensagem esperada (null = sem erro)].
 * O texto passa pela máscara/sanitização da tela antes de validar.
 */
const CASOS_RECIBO: [string, string, string | null][] = [
  // Obrigatório vazio
  ['payerName', '', 'Campo obrigatório.'],
  ['payerName', '   ', 'Campo obrigatório.'],
  ['payerName', '​­', 'Campo obrigatório.'],
  ['receiverDocument', '', 'Campo obrigatório.'],
  ['amount', '', 'Campo obrigatório.'],
  ['amount', '   ', 'Campo obrigatório.'],
  ['paymentMethod', '', 'Campo obrigatório.'],
  ['date', '', 'Campo obrigatório.'],
  // Opcional vazio não é erro; preenchido errado é
  ['payerDocument', '', null],
  ['payerDocument', '   ', null],
  ['payerDocument', '123', 'CPF ou CNPJ inválido.'],
  // Tamanho máximo (limite exato, um a mais e colagem gigante)
  ['payerName', 'a'.repeat(120), null],
  ['payerName', 'a'.repeat(121), 'Use no máximo 120 caracteres.'],
  ['city', 'a'.repeat(61), 'Use no máximo 60 caracteres.'],
  ['description', 'a'.repeat(301), 'Use no máximo 300 caracteres.'],
  // Formato inválido em texto livre
  ['payerName', 'Ana\nSilva', 'Este campo não aceita quebra de linha.'],
  ['payerName', 'Ana <script>', 'Caractere não permitido: "<".'],
  ['payerName', 'Ana\u0007', 'Caractere não permitido: U+0007.'],
  ['payerName', 'Ана', 'Caractere não permitido: "А".'],
  // CPF/CNPJ: dígito errado, repetidos, alfanumérico
  ['receiverDocument', '111.444.777-36', 'CPF ou CNPJ inválido.'],
  ['receiverDocument', '111.111.111-11', 'CPF ou CNPJ inválido.'],
  ['receiverDocument', '11222333000181', null],
  ['receiverDocument', '11.222.333/0001-82', 'CPF ou CNPJ inválido.'],
  ['receiverDocument', '12abc34501de35', null],
  ['receiverDocument', '12.ABC.345/01DE-36', 'CPF ou CNPJ inválido.'],
  ['receiverDocument', '00000000000000', 'CPF ou CNPJ inválido.'],
  // Colagem com lixo em volta: a máscara limpa e o documento continua válido
  ['receiverDocument', ' 111.444.777-35 ', null],
  ['receiverDocument', '111 444 777 35', null],
  ['receiverDocument', '1'.repeat(64), 'CPF ou CNPJ inválido.'],
  // Dinheiro: formatos estranhos e limites
  ['amount', '1.234,5', null],
  ['amount', 'R$ 1.234,56', null],
  ['amount', '0,01', null],
  ['amount', '0,00', 'O valor mínimo é R$ 0,01.'],
  ['amount', 'R$ 0,00', 'O valor mínimo é R$ 0,01.'],
  ['amount', '10.000.000,00', null],
  ['amount', '10.000.000,01', 'O valor máximo é R$ 10.000.000,00.'],
  ['amount', '1234.56', 'Valor inválido.'],
  ['amount', '1,2,3', 'Valor inválido.'],
  ['amount', '1,234', 'Valor inválido.'],
  ['amount', ',50', 'Valor inválido.'],
  ['amount', '9'.repeat(20), 'Valor inválido.'],
  // Data: impossível, fora dos limites, bissexto
  ['date', '2026-02-30', 'Data inválida.'],
  ['date', '2026-02-29', 'Data inválida.'],
  ['date', '2024-02-29', null],
  ['date', '2026-13-01', 'Data inválida.'],
  ['date', '03/12/2026', 'Data inválida.'],
  ['date', '1999-12-31', 'A data deve ser a partir de 01/01/2000.'],
  ['date', '2000-01-01', null],
  ['date', '2100-12-31', null],
  ['date', '2101-01-01', 'A data deve ser até 31/12/2100.'],
  // Select fora das opções
  ['paymentMethod', 'bitcoin', 'Escolha uma das opções.'],
  ['paymentMethod', 'PIX', 'Escolha uma das opções.'],
];

describe('recibo: mensagem na tela = mensagem do servidor', () => {
  it.each(CASOS_RECIBO.map(([name, raw, expected]) => [name, label(raw), expected, raw] as const))(
    '%s = %s → %j',
    async (name, _label, expected, raw) => {
      const values = typeAll(recibo.metas, { ...RECIBO_TELA, [name]: raw });

      const naTela = await clientErrors('recibo', values);
      const noServidor = await serverErrors('recibo', values);

      expect(naTela[name] ?? null).toBe(expected);
      expect(noServidor).toEqual(naTela);
    },
  );

  it('colagem gigante (100 mil caracteres) é barrada na tela, antes de ir ao servidor', async () => {
    const values = typeAll(recibo.metas, { ...RECIBO_TELA, payerName: 'a'.repeat(100_000) });

    expect((await clientErrors('recibo', values)).payerName).toBe('Use no máximo 120 caracteres.');
  });
});

describe('dinheiro pela tela: o que a pessoa vê depois de colar e sair do campo', () => {
  it.each([
    ['R$ 0,00', '0,00'],
    ['1.234,5', '1.234,50'],
    ['1234,5', '1.234,50'],
    [' 1500 ', '1.500,00'],
    // Sinal e notação científica não existem num campo de dinheiro: o lixo some.
    ['-5', '5,00'],
    ['1e3', '13,00'],
    ['1234.56', '1234.56'],
  ])('%j → %j', (colado, exibido) => {
    const amount = recibo.metas.find((f) => f.name === 'amount');
    if (!amount) throw new Error('sem campo amount');

    expect(typeInto(amount, colado)).toBe(exibido);
  });
});

describe('inteiros (contrato de aluguel): tela = servidor', () => {
  const aluguel = templateOf('contrato-de-aluguel');
  const dueDay = aluguel.metas.find((f) => f.kind === 'integer' && f.max === 31);
  if (!dueDay) throw new Error('contrato de aluguel sem dia de vencimento (1 a 31)');

  it.each([
    ['', 'Campo obrigatório.'],
    ['1', null],
    ['31', null],
    [' 7 ', null],
    ['007', null],
    ['0', 'Use um número entre 1 e 31.'],
    ['-0', 'Use um número entre 1 e 31.'],
    ['32', 'Use um número entre 1 e 31.'],
    ['-1', 'Use um número entre 1 e 31.'],
    ['10,5', 'Use um número inteiro.'],
    ['1e1', 'Use um número inteiro.'],
    ['+5', 'Use um número inteiro.'],
    // Até 15 dígitos vira número (fora da faixa); 16 ou mais não é inteiro seguro.
    ['9'.repeat(15), 'Use um número entre 1 e 31.'],
    ['9'.repeat(16), 'Use um número inteiro.'],
  ])(`${dueDay.name} = %s → %j`, async (raw, expected) => {
    const values = { [dueDay.name]: raw };

    const naTela = await clientErrors('contrato-de-aluguel', values);
    const noServidor = await serverErrors('contrato-de-aluguel', values);

    expect(naTela[dueDay.name] ?? null).toBe(expected);
    expect(noServidor).toEqual(naTela);
  });
});

describe('propriedade: em qualquer combinação, tela e servidor dão os mesmos erros', () => {
  /** Gerador determinístico (sem Math.random): a falha se repete igual. */
  function seeded(seed: number) {
    let s = seed;
    return () => {
      s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
      return s / 2_147_483_648;
    };
  }

  const LIXO = [
    '',
    '   ',
    'Zzq Ficticio',
    'a'.repeat(400),
    '52998224725',
    '529.982.247-26',
    '12abc34501de35',
    '1.234,5',
    '0,00',
    '-5',
    '1e3',
    '2026-02-30',
    '2024-02-29',
    'pix',
    '<b>x</b>',
    '\n',
    '😀',
    '31',
    '0',
  ];

  for (const templateId of templates.list().map((t) => t.meta.id)) {
    it(`${templateId}: 60 formulários sorteados`, async () => {
      const { metas } = templateOf(templateId);
      const rand = seeded(templateId.length * 7919);

      for (let i = 0; i < 60; i++) {
        const raw = Object.fromEntries(
          metas.map((f) => [f.name, LIXO[Math.floor(rand() * LIXO.length)] ?? '']),
        );
        const values = typeAll(metas, raw);

        expect(await serverErrors(templateId, values)).toEqual(
          await clientErrors(templateId, values),
        );
      }
    });
  }
});

describe('pior caso de tamanho: formulário válido na tela cabe no limite do servidor', () => {
  /** Valor válido mais "pesado" por campo: texto no tamanho máximo com caractere de 3 bytes. */
  function heaviest(field: FieldMeta): string {
    switch (field.kind) {
      case 'text':
      case 'textarea':
        // "—" (travessão) é permitido no texto e ocupa 3 bytes em UTF-8.
        return '—'.repeat(field.maxLength);
      case 'cpf':
        return '111.444.777-35';
      case 'cnpj':
      case 'cpfOrCnpj':
        return '12.ABC.345/01DE-35';
      case 'cep':
        return '01310-100';
      case 'money':
        return '1.000.000,00';
      case 'date':
        return field.min ?? '2026-12-03';
      case 'integer':
        return String(field.max);
      case 'select':
        return field.options.reduce((a, b) => (b.value.length > a.value.length ? b : a)).value;
    }
  }

  it.each(templates.list().map((t) => t.meta.id))(
    '%s: todos os textos no máximo ainda ficam abaixo de MAX_BODY_BYTES',
    async (templateId) => {
      const { metas } = templateOf(templateId);
      const values = Object.fromEntries(metas.map((f) => [f.name, heaviest(f)]));
      const body = JSON.stringify({
        templateId,
        formData: toFormData(metas, values),
        captchaToken: 'x'.repeat(2048),
      });

      const bytes = new TextEncoder().encode(body).length;

      expect(bytes).toBeLessThan(MAX_BODY_BYTES);
    },
  );
});

describe('máscara + schema: colagem de documento', () => {
  const field = (name: string) => {
    const f = recibo.metas.find((m) => m.name === name);
    if (!f) throw new Error(name);
    return f;
  };

  it('CNPJ alfanumérico em minúsculas vira maiúsculo e é aceito', async () => {
    const shown = typeInto(field('receiverDocument'), '12abc34501de35');

    expect(shown).toBe('12.ABC.345/01DE-35');
    expect(
      (await clientErrors('recibo', { ...RECIBO_TELA, receiverDocument: shown })).receiverDocument,
    ).toBeUndefined();
  });

  it('colagem de 1 milhão de caracteres é cortada no tamanho da máscara, sem travar', () => {
    const inicio = performance.now();

    const shown = typeInto(field('receiverDocument'), '7'.repeat(1_000_000));

    expect(shown).toBe('77.777.777/7777-77');
    expect(performance.now() - inicio).toBeLessThan(1000);
  });

  it('colar "CPF: 111.444.777-35" no campo CPF ou CNPJ tira o rótulo e fica o CPF válido', async () => {
    const shown = typeInto(field('receiverDocument'), 'CPF: 111.444.777-35');

    expect(shown).toBe('111.444.777-35');
    expect(
      (await clientErrors('recibo', { ...RECIBO_TELA, receiverDocument: shown })).receiverDocument,
    ).toBeUndefined();
  });

  it('texto DEPOIS do número continua recusado pelo schema (não vira documento por engano)', async () => {
    const shown = typeInto(field('receiverDocument'), '111.444.777-35 (Ana)');

    expect(
      (await clientErrors('recibo', { ...RECIBO_TELA, receiverDocument: shown })).receiverDocument,
    ).toBe('CPF ou CNPJ inválido.');
  });
});

describe('respostas reais da API → o que a tela faz', () => {
  const post = (api: ReturnType<typeof setup>['api'], body: string, contentType: string) =>
    api.request('/api/orders', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body,
    });
  const valid = () =>
    JSON.stringify({
      templateId: 'recibo',
      formData: toFormData(recibo.metas, typeAll(recibo.metas, RECIBO_TELA)),
      captchaToken: 'captcha-de-teste',
    });
  const interpret = async (res: Response) =>
    interpretCreateOrderResponse(
      res.status,
      await res.json().catch(() => null),
      recibo.known,
      isValidTokenFormat,
    );

  it('201 → created com um token no formato certo', async () => {
    const outcome = await interpret(await post(setup().api, valid(), 'application/json'));

    expect(outcome.kind).toBe('created');
  });

  it('422 de formulário → erros por campo (o captcha não foi gasto)', async () => {
    const { api, captcha } = setup();
    const body = JSON.stringify({
      templateId: 'recibo',
      formData: {},
      captchaToken: 'x',
    });

    const outcome = await interpret(await post(api, body, 'application/json'));

    expect(outcome.kind).toBe('invalid');
    expect(captcha.calls).toHaveLength(0);
  });

  it('403 captcha recusado → mensagem do robô e reset do widget', async () => {
    const outcome = await interpret(await post(setup('rejected').api, valid(), 'application/json'));

    expect(outcome).toEqual({
      kind: 'error',
      message: SUBMIT_MESSAGES.captchaFailed,
      resetCaptcha: true,
    });
  });

  it('503 captcha indisponível → "tente em instantes" e reset do widget', async () => {
    const outcome = await interpret(
      await post(setup('unavailable').api, valid(), 'application/json'),
    );

    expect(outcome).toEqual({
      kind: 'error',
      message: SUBMIT_MESSAGES.unavailable,
      resetCaptcha: true,
    });
  });

  it.each([
    ['400 JSON inválido', '{', 'application/json'],
    ['400 envelope inválido', JSON.stringify({ templateId: 1 }), 'application/json'],
    ['413 corpo grande', JSON.stringify({ x: 'a'.repeat(MAX_BODY_BYTES) }), 'application/json'],
    ['415 content-type errado', '{}', 'text/plain'],
  ])('%s → mensagem genérica, sem erro de campo', async (_, body, contentType) => {
    const outcome = await interpret(await post(setup().api, body, contentType));

    expect(outcome).toMatchObject({ kind: 'error', message: SUBMIT_MESSAGES.generic });
  });
});
