import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { LOCKED_TEXT, MAX_PAGES } from '../../../src/domain/pdf';
import { templates } from '../../../src/templates';
import { declaracaoDeResidencia } from '../../../src/templates/declaracao-de-residencia';
import {
  declaracaoText,
  type DeclaracaoDeResidenciaData,
} from '../../../src/templates/declaracao-de-residencia/render';
import { readPdf } from '../helpers/pdf-reader';
import {
  CNPJ_NUMERIC,
  CPF_A,
  CPF_B,
  CPF_C,
  CREATED_AT,
  FILLERS,
  allText,
  combinations,
  contentText,
  layoutSnapshot,
  markersFoundIn,
  readableText,
  sha256,
  textProblems,
  watermarks,
} from '../helpers/template-pdf';
import { PDF_TEST_TIMEOUT_MS } from '../helpers/timeouts';
import { DOCUMENT_PRICE_CENTS } from '../../../src/domain/pricing';

/** Entrada como vem do formulário (com máscara). Dados fictícios. */
function validInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    declarantName: 'Fulano de Tal Exemplo',
    declarantCpf: CPF_A,
    address: 'Rua das Flores, 123, apto 12, Jardim Exemplo, São Paulo/SP',
    cep: '01310-100',
    purpose: 'abertura de conta bancária',
    city: 'São Paulo',
    date: '2026-12-03',
    ...overrides,
  };
}

function without(field: string): Record<string, unknown> {
  const input = validInput();
  delete input[field];
  return input;
}

function parsed(overrides: Record<string, unknown> = {}): DeclaracaoDeResidenciaData {
  return declaracaoDeResidencia.schema.parse(validInput(overrides)) as DeclaracaoDeResidenciaData;
}

function issuesOf(input: unknown) {
  const result = declaracaoDeResidencia.schema.safeParse(input);
  expect(result.success).toBe(false);
  return result.success ? [] : result.error.issues;
}

const generate = (input: Record<string, unknown>, preview: boolean) =>
  declaracaoDeResidencia.generate(input, { preview, createdAt: CREATED_AT });

describe('declaração de residência: schema', () => {
  it('aceita entrada válida e normaliza CPF e CEP', () => {
    const data = parsed();
    expect(data.declarantCpf).toBe('52998224725');
    expect(data.cep).toBe('01310100');
  });

  it.each(['', '   ', null])('finalidade vazia (%j) vira ausente', (purpose) => {
    expect(parsed({ purpose }).purpose).toBeUndefined();
  });

  it.each([
    ['declarantName', 'a'.repeat(120)],
    ['address', 'a'.repeat(200)],
    ['purpose', 'a'.repeat(150)],
    ['city', 'a'.repeat(60)],
    ['date', '2000-01-01'],
    ['date', '2100-12-31'],
  ])('aceita %s no limite', (field, value) => {
    expect(declaracaoDeResidencia.schema.safeParse(validInput({ [field]: value })).success).toBe(
      true,
    );
  });

  it.each(Object.keys(validInput()).filter((k) => k !== 'purpose'))(
    'recusa campo obrigatório ausente (%s)',
    (field) => {
      expect(issuesOf(without(field)).map((i) => i.path[0])).toContain(field);
    },
  );

  it.each([
    ['declarantName', 'a'.repeat(121)],
    ['address', 'a'.repeat(201)],
    ['purpose', 'a'.repeat(151)],
    ['city', 'a'.repeat(61)],
    ['declarantName', '   '],
    ['declarantCpf', '529.982.247-24'],
    ['declarantCpf', '111.111.111-11'],
    // Declaração de residência é de pessoa física: CNPJ não serve.
    ['declarantCpf', CNPJ_NUMERIC],
    ['cep', '1310-100'],
    ['date', '2026-02-29'],
    ['date', '1999-12-31'],
    ['date', '2101-01-01'],
    ['address', 'Rua <script>'],
    ['declarantName', 'Fulano\nde Tal'],
  ])('recusa %s inválido', (field, value) => {
    expect(issuesOf(validInput({ [field]: value }))[0]?.path).toEqual([field]);
  });

  it('recusa chave extra', () => {
    expect(issuesOf(validInput({ rg: '12.345.678-9' }))[0]?.code).toBe('unrecognized_keys');
  });
});

describe('declaração de residência: texto', () => {
  it('com finalidade', () => {
    expect(declaracaoText(parsed())).toEqual({
      title: 'DECLARAÇÃO DE RESIDÊNCIA',
      declaration: [
        'Eu, Fulano de Tal Exemplo, inscrito(a) no CPF sob o nº 529.982.247-25, declaro, para fins ' +
          'de abertura de conta bancária e sob as penas da lei, que resido no endereço Rua das ' +
          'Flores, 123, apto 12, Jardim Exemplo, São Paulo/SP, CEP 01310-100.',
        'Declaro estar ciente de que esta declaração se presume verdadeira (art. 1º da Lei nº ' +
          '7.115/1983) e de que, se for falsa, estarei sujeito(a) às sanções civis, administrativas ' +
          'e criminais previstas na legislação (art. 2º da Lei nº 7.115/1983), inclusive ao crime ' +
          'de falsidade ideológica (art. 299 do Código Penal).',
      ],
      place: 'São Paulo, 3 de dezembro de 2026.',
      signature: { name: 'Fulano de Tal Exemplo', detail: 'CPF 529.982.247-25' },
    });
  });

  it('sem finalidade: "para os devidos fins"', () => {
    expect(declaracaoText(parsed({ purpose: '' })).declaration[0]).toContain(
      'declaro, para os devidos fins e sob as penas da lei, que resido',
    );
  });

  it('não duplica a pontuação da finalidade e do endereço', () => {
    const [first] = declaracaoText(
      parsed({ purpose: 'matrícula escolar.', address: 'Rua X, 1.' }),
    ).declaration;
    expect(first).toContain('para fins de matrícula escolar e sob as penas da lei');
    expect(first).toContain('no endereço Rua X, 1, CEP 01310-100.');
  });
});

describe('declaração de residência: PDF', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it('PDF final contém a declaração, o local/data e a assinatura, sem caixa', async () => {
    const { doc, pages } = await readPdf(await generate(validInput(), false));
    const text = contentText(pages);
    const t = declaracaoText(parsed());
    for (const p of [t.title, ...t.declaration, t.place]) expect(text).toContain(p);
    expect(text).toContain('Fulano de Tal Exemplo CPF 529.982.247-25');
    expect(text).not.toContain(LOCKED_TEXT);
    expect(pages).toHaveLength(1);
    expect(pages.flatMap((p) => p.rects)).toEqual([]);
    expect(pages.flatMap(watermarks)).toEqual([]);
    expect(doc.getTitle()).toBe('Declaração de residência');
  });

  it('prévia: só título, duas caixas e local/data, com marca d’água', async () => {
    const { pages } = await readPdf(await generate(validInput(), true));
    expect(watermarks(pages[0]!).length).toBeGreaterThan(0);
    expect(pages.flatMap((p) => p.rects)).toHaveLength(2);
    const body = contentText(pages);
    expect(body).toBe(
      `DECLARAÇÃO DE RESIDÊNCIA ${LOCKED_TEXT} São Paulo, 3 de dezembro de 2026. ${LOCKED_TEXT}`,
    );
  });

  it('texto que parece comando de PDF sai literal', async () => {
    const address = ') Tj ET BT /F1 99 Tf (x) Tj \\( endstream %%EOF';
    const { pages } = await readPdf(await generate(validInput({ address }), false));
    expect(allText(pages)).toContain(address);
  });
});

describe(
  'declaração de residência: prévia esconde a declaração e a assinatura',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    const HIDDEN = ['Zzqdeclarante', CPF_C, 'Zzqendereco', '04538-133', 'penas', 'falsidade'];
    const input = validInput({
      declarantName: 'Zzqdeclarante Marcador Inventado',
      declarantCpf: CPF_C,
      address: 'Rua Zzqendereco, 10',
      cep: '04538-133',
    });

    it('nenhum dado pessoal nem a frase da declaração está em lugar nenhum da prévia', async () => {
      expect(await markersFoundIn(await generate(input, true), [...HIDDEN, '39053344705'])).toEqual(
        [],
      );
    });

    it('controle: no PDF final, os mesmos marcadores são encontrados', async () => {
      expect(await markersFoundIn(await generate(input, false), HIDDEN)).toEqual(HIDDEN);
    });

    it('a prévia é idêntica byte a byte para quaisquer nome, CPF, endereço e finalidade', async () => {
      const variants = [
        {},
        { declarantName: 'A', declarantCpf: CPF_B, address: 'B', cep: '00000-001', purpose: '' },
        { declarantName: 'W'.repeat(120), address: 'W'.repeat(200), purpose: 'W'.repeat(150) },
      ];
      const hashes = new Set<string>();
      for (const v of variants) hashes.add(sha256(await generate(validInput(v), true)));
      expect(hashes.size).toBe(1);
    });
  },
);

describe('declaração de residência: pior entrada', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it.each(FILLERS.flatMap(([name, fill]) => [true, false].map((p) => [name, fill, p] as const)))(
    'todos os campos no limite (%s, prévia=%s) cabem em uma página',
    async (_, fill, preview) => {
      const input = validInput({
        declarantName: fill(120),
        address: fill(200),
        purpose: fill(150),
        city: fill(60),
        date: '2026-09-28',
      });
      const { pages } = await readPdf(await generate(input, preview));
      expect(pages.length).toBeLessThanOrEqual(MAX_PAGES);
      expect(pages).toHaveLength(1);
    },
  );
});

describe(
  'declaração de residência v1: PDF final congelado (caracterização)',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /* Se este snapshot quebrar, o texto ou o layout da v1 mudou: suba `meta.version`. */
    it('texto, posição e fonte de cada linha da declaração de referência', async () => {
      const { pages } = await readPdf(await generate(validInput(), false));
      expect(layoutSnapshot(pages)).toMatchSnapshot();
    });
  },
);

describe('declaração de residência: registro', () => {
  it('versão 1, preço único, nome', () => {
    expect(templates.latest('declaracao-de-residencia')).toBe(declaracaoDeResidencia);
    expect(templates.get('declaracao-de-residencia', 1)).toBe(declaracaoDeResidencia);
    expect(declaracaoDeResidencia.meta).toMatchObject({
      id: 'declaracao-de-residencia',
      version: 1,
      priceCents: DOCUMENT_PRICE_CENTS,
      name: 'Declaração de residência',
    });
  });
});

describe(
  'declaração de residência: combinações de finalidade, endereço e cidade',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /* Teste de propriedade: finalidade ausente ou digitada com cada final possível × endereço × cidade. */
    const ALL = combinations({
      purpose: [
        '',
        'matrícula escolar',
        'matrícula escolar.',
        'matrícula escolar,',
        'matrícula escolar;',
        'matrícula escolar:',
        'matrícula escolar...',
        'comprovação junto ao "Banco Exemplo"',
        'matrícula (ensino médio)',
      ],
      address: [
        'Rua X, 1',
        'Rua X, 1.',
        'Rua X, 1,',
        'Rua X, 1 ;',
        'Rua X, 1 (fundos)',
        'Rua “Das Flores”, 1',
      ],
      city: ['São Paulo', 'São Paulo.', 'São Paulo,'],
    });

    const fullText = (overrides: Record<string, unknown>) => {
      const t = declaracaoText(parsed(overrides));
      return [t.title, ...t.declaration, t.place, t.signature.name, t.signature.detail].join('\n');
    };

    it('o texto de toda combinação é bem formado (sem undefined, espaço ou pontuação dupla, parênteses vazios)', () => {
      const failures = ALL.flatMap((combo) =>
        textProblems(fullText(combo)).map((p) => `${JSON.stringify(combo)}: ${p}`),
      );
      expect(failures).toEqual([]);
    });

    it('com finalidade usa "para fins de"; sem finalidade, "para os devidos fins"', () => {
      for (const combo of ALL) {
        const [first] = declaracaoText(parsed(combo)).declaration;
        const expected = combo.purpose === '' ? 'para os devidos fins e sob' : 'para fins de ';
        expect(first, JSON.stringify(combo)).toContain(expected);
      }
    });

    it.each([
      { declarantName: 'Fulano de Tal,' },
      { declarantName: 'Fulano de Tal ;' },
      { declarantName: 'Fulano de Tal:' },
      { purpose: 'matrícula escolar!' },
      { purpose: 'matrícula escolar?' },
      { address: 'Rua X, 1!' },
      { city: 'São Paulo!' },
      { city: 'SP?' },
    ])('texto digitado com pontuação no fim (%j) sai bem formado', (overrides) => {
      expect(textProblems(fullText(overrides))).toEqual([]);
    });

    it('nome terminado em vírgula sai limpo na declaração e na assinatura', () => {
      const t = declaracaoText(parsed({ declarantName: 'Fulano de Tal,' }));
      expect(t.declaration[0]).toMatch(/^Eu, Fulano de Tal, inscrito\(a\)/);
      expect(t.signature.name).toBe('Fulano de Tal');
    });

    it('o endereço termina em ", CEP" sem a pontuação digitada pela pessoa', () => {
      for (const address of ['Rua X, 1.', 'Rua X, 1,', 'Rua X, 1 ;']) {
        expect(declaracaoText(parsed({ address })).declaration[0]).toContain(
          'no endereço Rua X, 1, CEP 01310-100.',
        );
      }
    });

    it('PDF final de cada combinação: bem formado e em uma página', async () => {
      for (const combo of ALL) {
        const { pages } = await readPdf(await generate(validInput(combo), false));
        const label = JSON.stringify(combo);
        expect(pages, label).toHaveLength(1);
        expect(textProblems(readableText(pages)), label).toEqual([]);
      }
    });

    it('a prévia de qualquer combinação com a mesma cidade é idêntica byte a byte', async () => {
      const hashes = new Set<string>();
      for (const combo of ALL.filter((c) => c.city === 'São Paulo')) {
        hashes.add(sha256(await generate(validInput(combo), true)));
      }
      expect(hashes.size).toBe(1);
    });
  },
);

describe(
  'declaração de residência: generate valida a entrada',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    it('recusa chave extra também no generate (não só no schema)', async () => {
      await expect(generate(validInput({ rg: '12.345.678-9' }), false)).rejects.toThrow(ZodError);
    });

    it('recusa a entrada de outro documento (contrato de aluguel)', async () => {
      const other = {
        landlordName: 'Fulano de Tal Exemplo',
        landlordDocument: CPF_A,
        landlordAddress: 'Rua das Acácias, 45',
        tenantName: 'Beltrana Exemplo da Silva',
        tenantDocument: CPF_B,
        propertyAddress: 'Rua das Flores, 123',
        propertyCep: '01310-100',
        purpose: 'residencial',
        termMonths: 30,
        startDate: '2027-01-01',
        rentAmount: 250_000,
        dueDay: 10,
        adjustmentIndex: 'igpm',
        guarantee: 'caucao',
        penaltyRents: 3,
        city: 'São Paulo',
        signDate: '2026-12-20',
      };
      await expect(generate(other, false)).rejects.toThrow(ZodError);
    });

    it('recusa CNPJ também no generate (declaração é de pessoa física)', async () => {
      await expect(generate(validInput({ declarantCpf: CNPJ_NUMERIC }), false)).rejects.toThrow(
        ZodError,
      );
    });

    it.each(['address', 'purpose', 'city'])('recusa quebra de linha em %s', (field) => {
      expect(issuesOf(validInput({ [field]: 'Linha 1\nLinha 2' }))[0]).toMatchObject({
        path: [field],
        message: 'Este campo não aceita quebra de linha.',
      });
    });
  },
);
