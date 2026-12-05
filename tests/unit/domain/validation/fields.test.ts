import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import {
  cepField,
  cnpjField,
  cpfField,
  cpfOrCnpjField,
  dateField,
  inGroup,
  integerField,
  moneyField,
  optional,
  schemaFromFields,
  selectField,
  textareaField,
  textField,
  type Field,
  type FormData,
} from '../../../../src/domain/validation/fields';

/*
 * Dados fictícios: CPFs/CNPJs com DV calculado para o teste, nomes inventados.
 * Caracteres invisíveis sempre escritos como \uXXXX, para ficarem visíveis no código.
 */

/** Valida um valor isolado no schema do campo e devolve as mensagens de erro (ou []). */
function errorsOf(field: Field, value: unknown): string[] {
  const result = field.schema.safeParse(value);
  return result.success ? [] : result.error.issues.map((i: z.core.$ZodIssue) => i.message);
}

function parse(field: Field, value: unknown): unknown {
  return field.schema.parse(value);
}

/** Cópia do objeto sem a chave (simula o campo ausente no envio). */
function without<T extends object>(obj: T, key: keyof T): Partial<T> {
  const copy: Partial<T> = { ...obj };
  delete copy[key];
  return copy;
}

const CHAR_MSG = (shown: string) => `Caractere não permitido: ${shown}.`;

describe('textField', () => {
  const name = textField({ name: 'name', label: 'Nome', maxLength: 10 });

  it('devolve o texto sem espaços nas pontas', () => {
    expect(parse(name, '  Ana Souza  ')).toBe('Ana Souza');
  });

  it('aceita exatamente o tamanho máximo', () => {
    expect(errorsOf(name, 'a'.repeat(10))).toEqual([]);
  });

  it('recusa um caractere acima do máximo', () => {
    expect(errorsOf(name, 'a'.repeat(11))).toEqual(['Use no máximo 10 caracteres.']);
  });

  it('mede o tamanho depois do trim (máximo + espaços nas pontas é aceito)', () => {
    expect(parse(name, `   ${'a'.repeat(10)}   `)).toBe('a'.repeat(10));
  });

  it('mede o tamanho depois do trim (máximo + 1 com espaços nas pontas é recusado)', () => {
    expect(errorsOf(name, `  ${'a'.repeat(11)}  `)).toEqual(['Use no máximo 10 caracteres.']);
  });

  it('normaliza para NFC: "e" + acento combinante vira "é" e conta como 1 caractere', () => {
    const decomposed = 'Jose\u0301' + 'a'.repeat(6); // 11 unidades antes do NFC, 10 depois
    expect(parse(name, decomposed)).toBe('José' + 'a'.repeat(6));
  });

  it('recusa quebra de linha com mensagem própria', () => {
    expect(errorsOf(name, 'Ana\nSouza')).toEqual(['Este campo não aceita quebra de linha.']);
  });

  it('troca tabulação por espaço em vez de recusar', () => {
    expect(parse(name, 'Ana\tSouza')).toBe('Ana Souza');
  });

  it('remove caracteres invisíveis colados (ZWSP, hífen suave, BOM) em vez de recusar', () => {
    expect(parse(name, '\uFEFFAn\u200Ba\u00AD')).toBe('Ana');
  });

  it.each([
    ['emoji', 'Ana \u{1F600}', '"\u{1F600}"'],
    ['outro alfabeto', 'Иван', '"И"'],
    ['letra de largura total', 'Ａna', '"Ａ"'],
    ['sinal de vezes', '2×3', '"×"'],
    ['sinal de menor', 'a<b', '"<"'],
  ])('recusa %s mostrando o caractere entre aspas', (_, value, shown) => {
    expect(errorsOf(name, value)).toEqual([CHAR_MSG(shown)]);
  });

  it.each([
    ['caractere nulo', 'An\u0000a', 'U+0000'],
    ['inversão bidirecional', 'An\u202Ea', 'U+202E'],
    ['marca combinante solta', 'q\u0301', 'U+0301'],
  ])('recusa %s mostrando o código (%s), já que não é visível', (_, value, shown) => {
    expect(errorsOf(name, value)).toEqual([CHAR_MSG(shown)]);
  });

  it.each([
    ['vazio', ''],
    ['só espaços', '    '],
    ['só invisíveis', '\u200B\uFEFF'],
    ['ausente', undefined],
    ['null', null],
  ])('recusa valor %s com "Campo obrigatório."', (_, value) => {
    expect(errorsOf(name, value)).toEqual(['Campo obrigatório.']);
  });

  it('recusa valor que não é texto', () => {
    expect(errorsOf(name, 123)).toEqual(['Campo obrigatório.']);
  });

  describe('teto de tamanho antes de normalizar (maxLength * 4 + 64)', () => {
    // maxLength 10 → teto bruto de 104 caracteres.
    it('aceita entrada bruta no teto que fica válida depois do trim', () => {
      expect(parse(name, 'Ana' + ' '.repeat(101))).toBe('Ana');
    });

    it('recusa entrada bruta acima do teto, mesmo que ficasse válida depois do trim', () => {
      expect(errorsOf(name, 'Ana' + ' '.repeat(102))).toEqual(['Use no máximo 10 caracteres.']);
    });

    it('recusa entrada gigante (1 MB) com a mensagem de tamanho', () => {
      expect(errorsOf(name, 'a'.repeat(1_000_000))).toEqual(['Use no máximo 10 caracteres.']);
    });
  });

  it('expõe metadados do tipo "text" com o tamanho máximo', () => {
    expect(name.meta).toEqual({
      name: 'name',
      label: 'Nome',
      required: true,
      kind: 'text',
      maxLength: 10,
    });
  });

  it.each([0, -1, Number.NaN])('lança na definição quando maxLength é %s', (maxLength) => {
    expect(() => textField({ name: 'x', label: 'X', maxLength })).toThrow(/invalid range/);
  });
});

describe('textareaField', () => {
  const notes = textareaField({ name: 'notes', label: 'Observações', maxLength: 20 });

  it('aceita quebra de linha', () => {
    expect(parse(notes, 'linha 1\nlinha 2')).toBe('linha 1\nlinha 2');
  });

  it('normaliza \\r\\n para \\n', () => {
    expect(parse(notes, 'linha 1\r\nlinha 2')).toBe('linha 1\nlinha 2');
  });

  it('junta 3 ou mais quebras de linha seguidas em 2 na saída', () => {
    expect(parse(notes, 'a\n\n\n\n\nb\r\n\r\n\r\nc')).toBe('a\n\nb\n\nc');
  });

  it('conta \\r\\n como um caractere depois de normalizar (limite exato)', () => {
    const value = 'a'.repeat(9) + '\r\n' + 'b'.repeat(10); // 21 antes, 20 depois
    expect(errorsOf(notes, value)).toEqual([]);
  });

  it('recusa um caractere acima do máximo', () => {
    expect(errorsOf(notes, 'a'.repeat(21))).toEqual(['Use no máximo 20 caracteres.']);
  });

  it('troca tabulação por espaço', () => {
    expect(parse(notes, 'a\tb')).toBe('a b');
  });

  it('recusa emoji', () => {
    expect(errorsOf(notes, 'ok \u{1F600}')).toEqual([CHAR_MSG('"\u{1F600}"')]);
  });

  it('lança na definição quando maxLength é 0', () => {
    expect(() => textareaField({ name: 'x', label: 'X', maxLength: 0 })).toThrow(/invalid range/);
  });
});

describe('cpfField', () => {
  const cpf = cpfField({ name: 'cpf', label: 'CPF' });

  it('devolve o CPF só com dígitos', () => {
    expect(parse(cpf, '529.982.247-25')).toBe('52998224725');
  });

  it('aceita espaços nas pontas', () => {
    expect(parse(cpf, '  111.444.777-35 ')).toBe('11144477735');
  });

  it('recusa CPF com dígito verificador errado', () => {
    expect(errorsOf(cpf, '529.982.247-26')).toEqual(['CPF inválido.']);
  });

  it('recusa CNPJ no campo de CPF', () => {
    expect(errorsOf(cpf, '11.222.333/0001-81')).toEqual(['CPF inválido.']);
  });

  it('aceita entrada bruta de 64 caracteres (CPF com espaços em volta)', () => {
    const padded = '529.982.247-25'.padEnd(64, ' ');
    expect(parse(cpf, padded)).toBe('52998224725');
  });

  it('recusa entrada bruta com mais de 64 caracteres com a mensagem do documento', () => {
    const padded = '529.982.247-25'.padEnd(65, ' ');
    expect(errorsOf(cpf, padded)).toEqual(['CPF inválido.']);
  });
});

describe.each([
  ['CPF', cpfField({ name: 'a', label: 'A' }), 'CPF inválido.'],
  ['CNPJ', cnpjField({ name: 'a', label: 'A' }), 'CNPJ inválido.'],
  ['CPF ou CNPJ', cpfOrCnpjField({ name: 'a', label: 'A' }), 'CPF ou CNPJ inválido.'],
  ['CEP', cepField({ name: 'a', label: 'A' }), 'CEP inválido.'],
])('campo de documento (%s)', (_, field, invalidMessage) => {
  it.each([
    ['vazio', ''],
    ['só espaços', '   '],
    ['ausente', undefined],
    ['null', null],
  ])('mostra só "Campo obrigatório." quando %s', (_, value) => {
    expect(errorsOf(field, value)).toEqual(['Campo obrigatório.']);
  });

  it('recusa entrada acima de 64 caracteres com a mensagem do documento', () => {
    expect(errorsOf(field, '1'.repeat(65))).toEqual([invalidMessage]);
  });
});

describe('cnpjField', () => {
  const cnpj = cnpjField({ name: 'cnpj', label: 'CNPJ' });

  it('devolve CNPJ numérico sem máscara', () => {
    expect(parse(cnpj, '11.222.333/0001-81')).toBe('11222333000181');
  });

  it('devolve CNPJ alfanumérico em maiúsculas e sem máscara', () => {
    expect(parse(cnpj, '12.abc.345/01de-35')).toBe('12ABC34501DE35');
  });

  it('recusa CNPJ com DV errado', () => {
    expect(errorsOf(cnpj, '12.ABC.345/01DE-34')).toEqual(['CNPJ inválido.']);
  });

  it('recusa CPF no campo de CNPJ', () => {
    expect(errorsOf(cnpj, '529.982.247-25')).toEqual(['CNPJ inválido.']);
  });
});

describe('cpfOrCnpjField', () => {
  const doc = cpfOrCnpjField({ name: 'payerDoc', label: 'CPF ou CNPJ' });

  it('aceita CPF e devolve só dígitos (11 caracteres)', () => {
    expect(parse(doc, '529.982.247-25')).toBe('52998224725');
  });

  it('aceita CNPJ numérico e devolve sem máscara (14 caracteres)', () => {
    expect(parse(doc, '11.222.333/0001-81')).toBe('11222333000181');
  });

  it('aceita CNPJ alfanumérico e devolve em maiúsculas', () => {
    expect(parse(doc, 'ab.1cd.2ef/0001-70')).toBe('AB1CD2EF000170');
  });

  it.each(['529.982.247-26', '11.222.333/0001-82', '123'])(
    'recusa documento inválido (%s)',
    (v) => {
      expect(errorsOf(doc, v)).toEqual(['CPF ou CNPJ inválido.']);
    },
  );
});

describe('cepField', () => {
  const cep = cepField({ name: 'cep', label: 'CEP' });

  it('devolve o CEP só com dígitos', () => {
    expect(parse(cep, '01310-100')).toBe('01310100');
  });

  it('recusa CEP com 7 dígitos', () => {
    expect(errorsOf(cep, '0131-010')).toEqual(['CEP inválido.']);
  });
});

describe('moneyField', () => {
  const amount = moneyField({ name: 'amount', label: 'Valor' });
  const limited = moneyField({ name: 'fee', label: 'Taxa', minCents: 100, maxCents: 50_000 });

  it('aceita centavos inteiros', () => {
    expect(parse(amount, 123456)).toBe(123456);
  });

  it('tem mínimo padrão de 1 centavo (aceita 1, recusa 0)', () => {
    expect(errorsOf(amount, 1)).toEqual([]);
    expect(errorsOf(amount, 0)).toEqual(['O valor mínimo é R$ 0,01.']);
  });

  it('tem máximo padrão de R$ 10.000.000,00 (aceita o limite, recusa 1 centavo a mais)', () => {
    expect(errorsOf(amount, 1_000_000_000)).toEqual([]);
    expect(errorsOf(amount, 1_000_000_001)).toEqual(['O valor máximo é R$ 10.000.000,00.']);
  });

  it('respeita mínimo e máximo configurados', () => {
    expect(errorsOf(limited, 100)).toEqual([]);
    expect(errorsOf(limited, 50_000)).toEqual([]);
    expect(errorsOf(limited, 99)).toEqual(['O valor mínimo é R$ 1,00.']);
    expect(errorsOf(limited, 50_001)).toEqual(['O valor máximo é R$ 500,00.']);
  });

  it.each([
    ['fracionado', 12.5],
    ['texto', '1234'],
    ['NaN', Number.NaN],
    ['infinito', Number.POSITIVE_INFINITY],
  ])('recusa valor %s com "Valor inválido."', (_, value) => {
    expect(errorsOf(amount, value)).toEqual(['Valor inválido.']);
  });

  it.each([
    ['ausente', undefined],
    ['null', null],
  ])('recusa valor %s com "Campo obrigatório."', (_, value) => {
    expect(errorsOf(amount, value)).toEqual(['Campo obrigatório.']);
  });

  it('recusa valor negativo', () => {
    expect(errorsOf(amount, -100)).toEqual(['O valor mínimo é R$ 0,01.']);
  });

  it('expõe mínimo e máximo nos metadados', () => {
    expect(limited.meta).toMatchObject({ kind: 'money', minCents: 100, maxCents: 50_000 });
  });

  it.each([
    ['mínimo maior que o máximo', { minCents: 500, maxCents: 100 }],
    ['máximo infinito', { maxCents: Number.POSITIVE_INFINITY }],
    ['mínimo NaN', { minCents: Number.NaN }],
  ])('lança na definição com %s', (_, limits) => {
    expect(() => moneyField({ name: 'x', label: 'X', ...limits })).toThrow(/invalid range/);
  });

  it('aceita mínimo igual ao máximo (valor fixo)', () => {
    const fixed = moneyField({ name: 'x', label: 'X', minCents: 990, maxCents: 990 });
    expect(errorsOf(fixed, 990)).toEqual([]);
  });
});

describe('dateField', () => {
  const date = dateField({ name: 'date', label: 'Data', min: '2026-01-01', max: '2026-12-31' });

  it('aceita data dentro do intervalo, incluindo os limites', () => {
    expect(errorsOf(date, '2026-01-01')).toEqual([]);
    expect(errorsOf(date, '2026-12-31')).toEqual([]);
    expect(parse(date, '2026-06-15')).toBe('2026-06-15');
  });

  it('recusa data anterior ao mínimo, mostrando o limite em DD/MM/AAAA', () => {
    expect(errorsOf(date, '2025-12-31')).toEqual(['A data deve ser a partir de 01/01/2026.']);
  });

  it('recusa data posterior ao máximo, mostrando o limite em DD/MM/AAAA', () => {
    expect(errorsOf(date, '2027-01-01')).toEqual(['A data deve ser até 31/12/2026.']);
  });

  it('recusa data inexistente', () => {
    expect(errorsOf(dateField({ name: 'd', label: 'D' }), '2026-02-29')).toEqual([
      'Data inválida.',
    ]);
  });

  it('recusa formato brasileiro (dd/mm/aaaa)', () => {
    expect(errorsOf(date, '15/06/2026')).toContain('Data inválida.');
  });

  it('recusa ausente com "Campo obrigatório."', () => {
    expect(errorsOf(date, undefined)).toEqual(['Campo obrigatório.']);
  });

  it('lança na definição quando o limite mínimo é inválido', () => {
    expect(() => dateField({ name: 'd', label: 'D', min: '2026-02-30' })).toThrow(/invalid limit/);
  });

  it('lança na definição quando o limite máximo não está em AAAA-MM-DD', () => {
    expect(() => dateField({ name: 'd', label: 'D', max: '31/12/2026' })).toThrow(/invalid limit/);
  });

  it('lança na definição quando o mínimo é depois do máximo', () => {
    expect(() =>
      dateField({ name: 'd', label: 'D', min: '2026-12-31', max: '2026-01-01' }),
    ).toThrow(/min after max/);
  });

  it('só coloca min/max nos metadados quando foram definidos', () => {
    expect(dateField({ name: 'd', label: 'D' }).meta).not.toHaveProperty('min');
    expect(date.meta).toMatchObject({ kind: 'date', min: '2026-01-01', max: '2026-12-31' });
  });
});

describe('integerField', () => {
  const months = integerField({ name: 'months', label: 'Meses', min: 1, max: 12 });

  it('aceita inteiros dentro do intervalo, incluindo os limites', () => {
    expect(errorsOf(months, 1)).toEqual([]);
    expect(errorsOf(months, 12)).toEqual([]);
  });

  it.each([0, 13])('recusa %s fora do intervalo explicando o limite', (value) => {
    expect(errorsOf(months, value)).toEqual(['Use um número entre 1 e 12.']);
  });

  it.each([1.5, '6'])('recusa %j com "Use um número inteiro."', (value) => {
    expect(errorsOf(months, value)).toEqual(['Use um número inteiro.']);
  });

  it('recusa ausente com "Campo obrigatório."', () => {
    expect(errorsOf(months, undefined)).toEqual(['Campo obrigatório.']);
  });

  it.each([
    ['mínimo maior que o máximo', 10, 1],
    ['mínimo NaN', Number.NaN, 1],
    ['máximo infinito', 1, Number.POSITIVE_INFINITY],
  ])('lança na definição com %s', (_, min, max) => {
    expect(() => integerField({ name: 'x', label: 'X', min, max })).toThrow(/invalid range/);
  });
});

describe('selectField', () => {
  const kind = selectField({
    name: 'kind',
    label: 'Tipo',
    options: [
      { value: 'pf', label: 'Pessoa física' },
      { value: 'pj', label: 'Pessoa jurídica' },
    ],
  });

  it('aceita uma das opções', () => {
    expect(parse(kind, 'pj')).toBe('pj');
  });

  it.each(['PF', 'outro', '', 1])('recusa valor fora das opções (%j)', (value) => {
    expect(errorsOf(kind, value)).toEqual(['Escolha uma das opções.']);
  });

  it('recusa ausente com "Campo obrigatório."', () => {
    expect(errorsOf(kind, undefined)).toEqual(['Campo obrigatório.']);
  });

  it('lança na definição quando não há opções', () => {
    expect(() => selectField({ name: 'x', label: 'X', options: [] })).toThrow(/no options/);
  });

  it('lança na definição quando há valores repetidos', () => {
    expect(() =>
      selectField({
        name: 'x',
        label: 'X',
        options: [
          { value: 'a', label: 'A' },
          { value: 'a', label: 'Outro A' },
        ],
      }),
    ).toThrow(/duplicate option values/);
  });
});

describe('optional', () => {
  const notes = optional(textField({ name: 'notes', label: 'Observações', maxLength: 5 }));
  const cpf = optional(cpfField({ name: 'cpf', label: 'CPF' }));
  const amount = optional(moneyField({ name: 'amount', label: 'Valor' }));
  const kind = optional(
    selectField({ name: 'kind', label: 'Tipo', options: [{ value: 'pf', label: 'PF' }] }),
  );

  it.each([
    ['string vazia', ''],
    ['só espaços', '   '],
    ['null', null],
    ['ausente', undefined],
  ])('transforma %s em undefined', (_, value) => {
    expect(parse(notes, value)).toBeUndefined();
  });

  it('transforma CPF só com espaços em undefined', () => {
    expect(parse(cpf, '  ')).toBeUndefined();
  });

  it('transforma valor em dinheiro vazio ("") em undefined', () => {
    expect(parse(amount, '')).toBeUndefined();
  });

  it('transforma select vazio ("") em undefined', () => {
    expect(parse(kind, '')).toBeUndefined();
  });

  it('continua validando dinheiro quando preenchido', () => {
    expect(errorsOf(amount, 0)).toEqual(['O valor mínimo é R$ 0,01.']);
  });

  it('continua validando select quando preenchido', () => {
    expect(errorsOf(kind, 'pj')).toEqual(['Escolha uma das opções.']);
  });

  it('continua validando quando preenchido (texto acima do máximo)', () => {
    expect(errorsOf(notes, 'abcdef')).toEqual(['Use no máximo 5 caracteres.']);
  });

  it('continua validando quando preenchido (CPF inválido)', () => {
    expect(errorsOf(cpf, '529.982.247-26')).toEqual(['CPF inválido.']);
  });

  it('continua normalizando quando preenchido', () => {
    expect(parse(cpf, '529.982.247-25')).toBe('52998224725');
  });

  it('marca required: false nos metadados sem perder o resto', () => {
    expect(notes.meta).toMatchObject({
      name: 'notes',
      kind: 'text',
      maxLength: 5,
      required: false,
    });
  });
});

describe('inGroup', () => {
  const name = textField({ name: 'name', label: 'Nome', maxLength: 10 });
  const doc = optional(cpfField({ name: 'doc', label: 'CPF' }));

  it('carimba o grupo em cada campo, sem mudar nome, rótulo, obrigatoriedade nem schema', () => {
    const [a, b] = inGroup('Quem pagou', [name, doc] as const);

    expect(a.meta).toEqual({ ...name.meta, group: 'Quem pagou' });
    expect(b.meta).toEqual({ ...doc.meta, group: 'Quem pagou' });
    expect(a.schema).toBe(name.schema);
    expect(b.schema).toBe(doc.schema);
    expect(a.name).toBe('name');
  });

  it('não altera os campos recebidos', () => {
    inGroup('Quem pagou', [name]);
    expect(name.meta.group).toBeUndefined();
  });

  it('o schema do documento é o mesmo com e sem grupo', () => {
    const plain = schemaFromFields([name, doc]);
    const grouped = schemaFromFields(inGroup('G', [name, doc] as const));
    const input = { name: '  Ana  ', doc: '' };

    expect(grouped.parse(input)).toEqual(plain.parse(input));
    expect(grouped.safeParse({}).error?.issues).toEqual(plain.safeParse({}).error?.issues);
  });

  it.each(['', '   ', ' Quem pagou', 'Quem pagou '])('rótulo inválido %j lança', (label) => {
    expect(() => inGroup(label, [name])).toThrow('inGroup');
  });

  it('grupo sem campos lança', () => {
    expect(() => inGroup('Vazio', [])).toThrow('no fields');
  });

  it('grupo dentro de grupo lança (o de fora sobrescreveria o de dentro)', () => {
    expect(() => inGroup('Fora', inGroup('Dentro', [name]))).toThrow('Dentro');
  });

  it('a tupla continua tipada campo a campo', () => {
    expectTypeOf(inGroup('G', [name, doc] as const)).toEqualTypeOf<
      readonly [typeof name, typeof doc]
    >();
  });
});

describe('schemaFromFields', () => {
  const fields = [
    textField({ name: 'name', label: 'Nome', maxLength: 50 }),
    cpfField({ name: 'cpf', label: 'CPF' }),
    cnpjField({ name: 'cnpj', label: 'CNPJ' }),
    cepField({ name: 'cep', label: 'CEP' }),
    moneyField({ name: 'amount', label: 'Valor' }),
    dateField({ name: 'date', label: 'Data', min: '2026-01-01' }),
    selectField({
      name: 'kind',
      label: 'Tipo',
      options: [
        { value: 'pf', label: 'Pessoa física' },
        { value: 'pj', label: 'Pessoa jurídica' },
      ],
    }),
    optional(textareaField({ name: 'notes', label: 'Observações', maxLength: 200 })),
  ] as const;
  const schema = schemaFromFields(fields);

  const validInput = {
    name: '  Ana Souza Fictícia ',
    cpf: '529.982.247-25',
    cnpj: '12.abc.345/01de-35',
    cep: '01310-100',
    amount: 15_000,
    date: '2026-03-10',
    kind: 'pf',
    notes: '',
  };

  it('devolve os dados normalizados', () => {
    expect(schema.parse(validInput)).toEqual({
      name: 'Ana Souza Fictícia',
      cpf: '52998224725',
      cnpj: '12ABC34501DE35',
      cep: '01310100',
      amount: 15_000,
      date: '2026-03-10',
      kind: 'pf',
      notes: undefined,
    });
  });

  it('aceita a ausência do campo opcional', () => {
    expect(schema.safeParse(without(validInput, 'notes')).success).toBe(true);
  });

  it('recusa chave que não é um dos campos', () => {
    const result = schema.safeParse({ ...validInput, isAdmin: true });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ code: 'unrecognized_keys', keys: ['isAdmin'] });
  });

  it('recusa "__proto__" vindo de JSON e não polui Object.prototype', () => {
    const body = JSON.stringify({ ...validInput }).replace(
      /^\{/,
      '{"__proto__":{"polluted":true},',
    );
    const input: unknown = JSON.parse(body);

    const result = schema.safeParse(input);

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({
      code: 'unrecognized_keys',
      keys: ['__proto__'],
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each(['name', 'cpf', 'cnpj', 'cep', 'amount', 'date', 'kind'] as const)(
    'recusa campo obrigatório ausente (%s) com "Campo obrigatório."',
    (key) => {
      const result = schema.safeParse(without(validInput, key));
      expect(result.success).toBe(false);
      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: [key], message: 'Campo obrigatório.' }),
      ]);
    },
  );

  it('recusa select fora das opções', () => {
    const result = schema.safeParse({ ...validInput, kind: 'admin' });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ['kind'], message: 'Escolha uma das opções.' }),
    ]);
  });

  it.each([
    ['não inteiro', 10.5, 'Valor inválido.'],
    ['abaixo do mínimo', 0, 'O valor mínimo é R$ 0,01.'],
    ['acima do máximo', 1_000_000_001, 'O valor máximo é R$ 10.000.000,00.'],
  ])('recusa valor %s', (_, amount, message) => {
    const result = schema.safeParse({ ...validInput, amount });
    expect(result.error?.issues).toEqual([expect.objectContaining({ path: ['amount'], message })]);
  });

  it('recusa data antes do mínimo', () => {
    const result = schema.safeParse({ ...validInput, date: '2025-12-31' });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['date'],
        message: 'A data deve ser a partir de 01/01/2026.',
      }),
    ]);
  });

  it('valida o opcional quando preenchido', () => {
    const result = schema.safeParse({ ...validInput, notes: 'Linha 1\r\nLinha 2 \u{1F600}' });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ['notes'], message: CHAR_MSG('"\u{1F600}"') }),
    ]);
  });

  it('reporta todos os campos inválidos de uma vez', () => {
    const result = schema.safeParse({ ...validInput, cpf: '111.111.111-11', cep: '123' });
    expect(result.error?.issues.map((i) => i.path[0])).toEqual(['cpf', 'cep']);
  });

  it('lança quando dois campos têm o mesmo nome', () => {
    expect(() =>
      schemaFromFields([
        textField({ name: 'name', label: 'Nome', maxLength: 10 }),
        cpfField({ name: 'name', label: 'CPF' }),
      ]),
    ).toThrow('Duplicate field name: name');
  });

  it('aceita campo chamado "constructor" (nome herdado de Object não é duplicata)', () => {
    const s = schemaFromFields([textField({ name: 'constructor', label: 'X', maxLength: 10 })]);
    expect(s.parse({ constructor: 'Ana' })).toEqual({ constructor: 'Ana' });
  });

  it('tem metadados serializáveis em JSON (podem ir para o navegador)', () => {
    const metas = fields.map((f) => f.meta);
    expect(JSON.parse(JSON.stringify(metas))).toEqual(metas);
  });

  it('inclui help nos metadados só quando informado', () => {
    const withHelp = textField({ name: 'a', label: 'A', help: 'Como no RG', maxLength: 5 });
    const withoutHelp = textField({ name: 'b', label: 'B', maxLength: 5 });
    expect(withHelp.meta.help).toBe('Como no RG');
    expect(withoutHelp.meta).not.toHaveProperty('help');
  });
});

describe('inferência de tipos (checada pelo typecheck, não em runtime)', () => {
  const fields = [
    textField({ name: 'name', label: 'Nome', maxLength: 50 }),
    optional(textField({ name: 'nickname', label: 'Apelido', maxLength: 20 })),
    moneyField({ name: 'amount', label: 'Valor' }),
    selectField({
      name: 'kind',
      label: 'Tipo',
      options: [
        { value: 'pf', label: 'PF' },
        { value: 'pj', label: 'PJ' },
      ],
    }),
  ] as const;

  it('FormData usa os nomes literais e os tipos de saída de cada campo', () => {
    expectTypeOf<FormData<typeof fields>['name']>().toEqualTypeOf<string>();
    expectTypeOf<FormData<typeof fields>['nickname']>().toEqualTypeOf<string | undefined>();
    expectTypeOf<FormData<typeof fields>['amount']>().toEqualTypeOf<number>();
    expectTypeOf<FormData<typeof fields>['kind']>().toEqualTypeOf<'pf' | 'pj'>();
    expectTypeOf<keyof FormData<typeof fields>>().toEqualTypeOf<
      'name' | 'nickname' | 'amount' | 'kind'
    >();
  });

  it('a saída do schemaFromFields é igual ao FormData', () => {
    expectTypeOf(schemaFromFields(fields)).toExtend<z.ZodType<FormData<typeof fields>>>();
    expectTypeOf<z.output<ReturnType<typeof schemaFromFields<typeof fields>>>>().toEqualTypeOf<
      FormData<typeof fields>
    >();
  });
});
