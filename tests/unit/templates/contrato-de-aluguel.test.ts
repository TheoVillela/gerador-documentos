import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { LOCKED_TEXT, MAX_PAGES } from '../../../src/domain/pdf';
import { templates } from '../../../src/templates';
import { contratoDeAluguel } from '../../../src/templates/contrato-de-aluguel';
import {
  contratoDeAluguelText,
  type ContratoDeAluguelData,
} from '../../../src/templates/contrato-de-aluguel/render';
import {
  ADJUSTMENT_INDEXES,
  GUARANTEES,
  PURPOSES,
} from '../../../src/templates/contrato-de-aluguel/schema';
import { readPdf } from '../helpers/pdf-reader';
import {
  CNPJ_ALPHANUMERIC,
  CNPJ_NUMERIC,
  CPF_A,
  CPF_B,
  CREATED_AT,
  FILLERS,
  LONGEST_AMOUNT,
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

/**
 * Entrada como vem do formulário (com máscara). Dados fictícios. A caução pede
 * quantos aluguéis; trocar a garantia tira esse campo.
 */
function validInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const guarantee = String(overrides.guarantee ?? 'caucao');
  return {
    landlordName: 'Fulano de Tal Exemplo',
    landlordDocument: CPF_A,
    landlordAddress: 'Rua das Acácias, 45, Centro, Campinas/SP',
    tenantName: 'Beltrana Exemplo da Silva',
    tenantDocument: CPF_B,
    propertyAddress: 'Rua das Flores, 123, apto 12, Jardim Exemplo, São Paulo/SP',
    propertyCep: '01310-100',
    purpose: 'residencial',
    termMonths: 30,
    startDate: '2027-01-01',
    rentAmount: 250_000,
    dueDay: 10,
    adjustmentIndex: 'igpm',
    guarantee,
    ...(guarantee === 'caucao' ? { depositRents: 2 } : {}),
    penaltyRents: 3,
    city: 'São Paulo',
    signDate: '2026-12-20',
    ...overrides,
  };
}

function without(field: string): Record<string, unknown> {
  const input = validInput();
  delete input[field];
  return input;
}

function parsed(overrides: Record<string, unknown> = {}): ContratoDeAluguelData {
  return contratoDeAluguel.schema.parse(validInput(overrides)) as ContratoDeAluguelData;
}

function issuesOf(input: unknown) {
  const result = contratoDeAluguel.schema.safeParse(input);
  expect(result.success).toBe(false);
  return result.success ? [] : result.error.issues;
}

const fullText = (overrides: Record<string, unknown> = {}) => {
  const t = contratoDeAluguelText(parsed(overrides));
  return [
    t.title,
    ...t.parties.map((p) => p.qualification),
    t.intro,
    ...t.clauses.flatMap((c) => c.paragraphs),
    t.closing,
    t.place,
  ].join('\n');
};

const generate = (input: Record<string, unknown>, preview: boolean) =>
  contratoDeAluguel.generate(input, { preview, createdAt: CREATED_AT });

describe('contrato de aluguel: schema', () => {
  it('aceita entrada válida e normaliza CPF e CEP', () => {
    const data = parsed();
    expect(data.landlordDocument).toBe('52998224725');
    expect(data.tenantDocument).toBe('11144477735');
    expect(data.propertyCep).toBe('01310100');
  });

  it('aceita CNPJ (numérico e alfanumérico) nas partes', () => {
    const data = parsed({ landlordDocument: CNPJ_ALPHANUMERIC, tenantDocument: CNPJ_NUMERIC });
    expect(data.landlordDocument).toBe('12ABC34501DE35');
    expect(data.tenantDocument).toBe('11222333000181');
  });

  it.each([
    ...PURPOSES.map((o) => ['purpose', o.value] as const),
    ...ADJUSTMENT_INDEXES.map((o) => ['adjustmentIndex', o.value] as const),
    ...GUARANTEES.map((o) => ['guarantee', o.value] as const),
  ])('aceita %s = %s', (field, value) => {
    expect(contratoDeAluguel.schema.safeParse(validInput({ [field]: value })).success).toBe(true);
  });

  it.each([
    ['termMonths', 1],
    ['termMonths', 119],
    ['dueDay', 1],
    ['dueDay', 31],
    ['depositRents', 1],
    ['depositRents', 3],
    ['penaltyRents', 0],
    ['penaltyRents', 3],
    ['rentAmount', 1],
    ['rentAmount', 1_000_000_000],
    ['startDate', '2000-01-01'],
    ['signDate', '2100-12-31'],
  ])('aceita %s no limite (%s)', (field, value) => {
    expect(contratoDeAluguel.schema.safeParse(validInput({ [field]: value })).success).toBe(true);
  });

  it.each([
    ['landlordName', 120],
    ['tenantName', 120],
    ['landlordAddress', 200],
    ['propertyAddress', 200],
    ['city', 60],
  ])('aceita %s com exatamente %i caracteres', (field, max) => {
    expect(
      contratoDeAluguel.schema.safeParse(validInput({ [field]: 'a'.repeat(max) })).success,
    ).toBe(true);
  });

  it.each(Object.keys(validInput()))('recusa campo obrigatório ausente (%s)', (field) => {
    expect(issuesOf(without(field)).map((i) => i.path[0])).toContain(field);
  });

  it.each(['landlordName', 'tenantName', 'landlordAddress', 'propertyAddress', 'city'])(
    'recusa texto só com espaços (%s)',
    (field) => {
      expect(issuesOf(validInput({ [field]: '   ' }))[0]?.message).toBe('Campo obrigatório.');
    },
  );

  it.each([
    ['landlordName', 121],
    ['tenantName', 121],
    ['landlordAddress', 201],
    ['propertyAddress', 201],
    ['city', 61],
  ])('recusa %s acima do limite (%i caracteres)', (field, length) => {
    expect(issuesOf(validInput({ [field]: 'a'.repeat(length) }))[0]?.path).toEqual([field]);
  });

  it.each([
    ['landlordDocument', '529.982.247-24'],
    ['tenantDocument', '11.222.333/0001-91'],
    ['tenantDocument', '111.111.111-11'],
    ['propertyCep', '0131-100'],
  ])('recusa documento inválido (%s = %s)', (field, value) => {
    expect(issuesOf(validInput({ [field]: value }))[0]?.path).toEqual([field]);
  });

  it.each([
    ['termMonths', 0],
    ['termMonths', 120], // 10 anos exige vênia conjugal (art. 3º)
    ['termMonths', 12.5],
    ['dueDay', 0],
    ['dueDay', 32],
    ['depositRents', 0],
    ['depositRents', 4], // art. 38, § 2º: no máximo 3 aluguéis
    ['depositRents', 1.5],
    ['penaltyRents', -1],
    ['penaltyRents', 4],
    ['rentAmount', 0],
    ['rentAmount', 1_000_000_001],
    ['rentAmount', 1500.5],
    ['startDate', '2026-02-30'],
    ['startDate', '1999-12-31'],
    ['signDate', '2101-01-01'],
    ['signDate', '20/12/2026'],
  ])('recusa valor impossível ou fora do intervalo (%s = %s)', (field, value) => {
    expect(issuesOf(validInput({ [field]: value }))[0]?.path).toEqual([field]);
  });

  it.each([
    ['purpose', 'rural'],
    ['adjustmentIndex', 'IGP-M'],
    ['guarantee', 'titulo-de-capitalizacao'],
  ])('recusa opção desconhecida (%s = %s)', (field, value) => {
    expect(issuesOf(validInput({ [field]: value }))[0]?.path).toEqual([field]);
  });

  it('recusa chave extra', () => {
    expect(issuesOf(validInput({ email: 'x@example.com' }))[0]?.code).toBe('unrecognized_keys');
  });

  it.each(['', null, undefined])('caução exige quantos aluguéis (%j)', (depositRents) => {
    expect(issuesOf(validInput({ depositRents }))).toEqual([
      expect.objectContaining({
        path: ['depositRents'],
        message: 'Obrigatório na garantia por caução.',
      }),
    ]);
  });

  it.each(['fiador', 'seguro-fianca', 'sem-garantia'])(
    'garantia %s recusa a quantidade de aluguéis da caução',
    (guarantee) => {
      expect(issuesOf(validInput({ guarantee, depositRents: 2 }))).toEqual([
        expect.objectContaining({
          path: ['depositRents'],
          message: 'Deixe em branco: só vale na garantia por caução.',
        }),
      ]);
    },
  );

  it.each(['fiador', 'seguro-fianca', 'sem-garantia'])(
    'garantia %s aceita a caução em branco',
    (guarantee) => {
      expect(parsed({ guarantee, depositRents: '' }).depositRents).toBeUndefined();
    },
  );

  it('recusa caractere fora da lista permitida no endereço', () => {
    expect(issuesOf(validInput({ propertyAddress: 'Rua <b>X</b>' }))[0]?.path).toEqual([
      'propertyAddress',
    ]);
  });
});

describe('contrato de aluguel: texto', () => {
  it('qualifica pessoa física com endereço e pessoa jurídica pelo CNPJ', () => {
    const t = contratoDeAluguelText(
      parsed({ tenantName: 'Exemplo Comércio Ltda.', tenantDocument: CNPJ_NUMERIC }),
    );
    expect(t.parties).toEqual([
      {
        label: 'LOCADOR',
        qualification:
          'Fulano de Tal Exemplo, inscrito(a) no CPF sob o nº 529.982.247-25, residente e ' +
          'domiciliado(a) em Rua das Acácias, 45, Centro, Campinas/SP.',
      },
      {
        label: 'LOCATÁRIO',
        qualification:
          'Exemplo Comércio Ltda., pessoa jurídica inscrita no CNPJ sob o nº 11.222.333/0001-81.',
      },
    ]);
  });

  it('locador PJ "com sede em"', () => {
    const t = contratoDeAluguelText(parsed({ landlordDocument: CNPJ_NUMERIC }));
    expect(t.parties[0]?.qualification).toContain('com sede em Rua das Acácias');
  });

  it('finalidade muda o título e a cláusula do objeto', () => {
    expect(contratoDeAluguelText(parsed()).title).toBe('CONTRATO DE LOCAÇÃO DE IMÓVEL RESIDENCIAL');
    const commercial = contratoDeAluguelText(parsed({ purpose: 'comercial' }));
    expect(commercial.title).toBe('CONTRATO DE LOCAÇÃO DE IMÓVEL COMERCIAL');
    expect(commercial.clauses[0]?.paragraphs[0]).toContain('uso não residencial (comercial)');
  });

  it('o objeto não duplica a pontuação do endereço', () => {
    const t = contratoDeAluguelText(parsed({ propertyAddress: 'Rua X, 1.' }));
    expect(t.clauses[0]?.paragraphs[0]).toContain('situado em Rua X, 1, CEP 01310-100,');
  });

  it('aluguel com valor por extenso e vencimento', () => {
    expect(fullText()).toContain(
      'O aluguel mensal é de R$ 2.500,00 (dois mil e quinhentos reais), a ser pago até o dia 10 ' +
        'do mês seguinte ao vencido, pelo meio',
    );
  });

  it('sem garantia, o aluguel é antecipado (mês vincendo, art. 42), sem o "pode exigir"', () => {
    const text = fullText({ guarantee: 'sem-garantia' });
    expect(text).toContain(
      'a ser pago antecipadamente, até o dia 10 do mês vincendo (art. 42), pelo meio',
    );
    expect(text).not.toContain('mês seguinte ao vencido');
    expect(text).not.toContain('pode exigir');
    expect(fullText({ guarantee: 'sem-garantia', dueDay: 30 })).toContain(
      'até o dia 30 do mês vincendo (ou no último dia do mês, se o mês não tiver esse dia) (art. 42)',
    );
  });

  it.each(['caucao', 'fiador', 'seguro-fianca'])(
    'com garantia (%s), paga-se o mês vencido',
    (guarantee) => {
      const text = fullText({ guarantee });
      expect(text).toContain('até o dia 10 do mês seguinte ao vencido');
      expect(text).not.toContain('vincendo');
    },
  );

  it.each([
    [1, 'equivalente a 1 (um) aluguel, ou seja, R$ 2.500,00 (dois mil e quinhentos reais),'],
    [2, 'equivalente a 2 (dois) aluguéis, ou seja, R$ 5.000,00 (cinco mil reais),'],
    [3, 'equivalente a 3 (três) aluguéis, ou seja, R$ 7.500,00 (sete mil e quinhentos reais),'],
  ])('caução de %i aluguel(éis) com o valor por extenso', (depositRents, expected) => {
    expect(fullText({ depositRents })).toContain(`presta caução em dinheiro ${expected}`);
  });

  it('fiador: sem dados coletados, linhas para preencher à mão e o art. 828, I e II', () => {
    const clause = contratoDeAluguelText(parsed({ guarantee: 'fiador' })).clauses.find(
      (c) => c.title === 'DA GARANTIA',
    );
    const text = clause?.paragraphs.join('\n') ?? '';
    expect(text).toContain('arts. 827 e 828, I e II, do Código Civil');
    for (const label of ['Nome do FIADOR:', 'CPF do FIADOR:', 'Endereço do FIADOR:']) {
      expect(text).toMatch(new RegExp(`${label} _{20,}`));
    }
    expect(text).not.toMatch(/\(A\)|\(a\)/);
  });

  it('vencimento depois do dia 28 explica os meses sem esse dia', () => {
    expect(fullText({ dueDay: 31 })).toContain(
      'até o dia 31 do mês seguinte ao vencido (ou no último dia do mês, se o mês não tiver esse dia)',
    );
    expect(fullText({ dueDay: 28 })).not.toContain('último dia do mês');
  });

  it('prazo no singular com 1 mês', () => {
    expect(fullText({ termMonths: 1 })).toContain('A locação tem prazo de 1 mês, com início em');
    expect(fullText()).toContain('A locação tem prazo de 30 meses, com início em 1º de janeiro');
  });

  it.each([
    ['igpm', 'Índice Geral de Preços – Mercado (IGP-M), da Fundação Getulio Vargas'],
    ['ipca', 'Índice Nacional de Preços ao Consumidor Amplo (IPCA), do IBGE'],
    ['inpc', 'Índice Nacional de Preços ao Consumidor (INPC), do IBGE'],
  ])('índice %s por extenso', (adjustmentIndex, name) => {
    expect(fullText({ adjustmentIndex })).toContain(`variação acumulada no período do ${name}.`);
  });

  it.each([
    ['caucao', 'art. 38, § 2º'],
    ['fiador', 'art. 39'],
    ['seguro-fianca', 'art. 41'],
    ['sem-garantia', 'art. 42'],
  ])('garantia %s cita o artigo certo', (guarantee, article) => {
    const t = contratoDeAluguelText(parsed({ guarantee }));
    const clause = t.clauses.find((c) => c.title === 'DA GARANTIA');
    expect(clause?.paragraphs.join(' ')).toContain(article);
  });

  it('só a fiança acrescenta as assinaturas do fiador e do cônjuge', () => {
    const names = (guarantee: string) =>
      contratoDeAluguelText(parsed({ guarantee })).signatures.map((s) => s.name);
    expect(names('fiador')).toEqual([
      'Fulano de Tal Exemplo',
      'Beltrana Exemplo da Silva',
      'FIADOR',
      'CÔNJUGE DO FIADOR, SE HOUVER',
      'TESTEMUNHA 1',
      'TESTEMUNHA 2',
    ]);
    expect(names('caucao')).toEqual([
      'Fulano de Tal Exemplo',
      'Beltrana Exemplo da Silva',
      'TESTEMUNHA 1',
      'TESTEMUNHA 2',
    ]);
  });

  it.each([
    [1, 'multa equivalente a 1 (um) aluguel vigente na data'],
    [2, 'multa equivalente a 2 (dois) aluguéis vigentes na data'],
    [3, 'multa equivalente a 3 (três) aluguéis vigentes na data'],
  ])('multa de %i aluguel(éis), proporcional (art. 4º)', (penaltyRents, expected) => {
    const text = fullText({ penaltyRents });
    expect(text).toContain(expected);
    expect(text).toContain('reduzida proporcionalmente ao tempo do contrato já cumprido');
  });

  it('multa 0: devolução antecipada sem multa', () => {
    const text = fullText({ penaltyRents: 0 });
    expect(text).toContain('antes do fim do prazo sem pagar multa');
    expect(text).not.toContain('multa equivalente');
  });

  it('local e data da assinatura', () => {
    expect(contratoDeAluguelText(parsed()).place).toBe('São Paulo, 20 de dezembro de 2026.');
  });
});

describe('contrato de aluguel: PDF', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it('PDF final contém todo o texto e as assinaturas, sem marca d’água nem caixa', async () => {
    const { doc, pages } = await readPdf(await generate(validInput(), false));
    const text = contentText(pages);
    const t = contratoDeAluguelText(parsed());
    for (const p of [...t.clauses.flatMap((c) => c.paragraphs), t.closing, t.place, t.intro]) {
      expect(text).toContain(p);
    }
    expect(text).toContain('CLÁUSULA 10ª – DO FORO');
    expect(text).toContain('LOCADOR - CPF 529.982.247-25');
    expect(text).toContain('TESTEMUNHA 2');
    expect(text).not.toContain(LOCKED_TEXT);
    expect(pages.flatMap((p) => p.rects)).toEqual([]);
    expect(pages.flatMap(watermarks)).toEqual([]);
    expect(doc.getTitle()).toBe('Contrato de aluguel');
  });

  it('prévia: marca d’água, duas caixas e só título, partes, 1ª cláusula e local/data', async () => {
    const { pages } = await readPdf(await generate(validInput(), true));
    const text = allText(pages);
    expect(watermarks(pages[0]!).length).toBeGreaterThan(0);
    expect(pages.flatMap((p) => p.rects)).toHaveLength(2);
    expect(text).toContain('CONTRATO DE LOCAÇÃO DE IMÓVEL RESIDENCIAL');
    expect(text).toContain('CLÁUSULA 1ª – DO OBJETO');
    expect(text).toContain('São Paulo, 20 de dezembro de 2026.');
    expect(text).not.toContain('CLÁUSULA 2ª');
  });

  it('texto que parece comando de PDF sai literal', async () => {
    const landlordName = ') Tj ET BT /F1 99 Tf (x) Tj \\( endstream %%EOF';
    const { pages } = await readPdf(await generate(validInput({ landlordName }), false));
    expect(allText(pages)).toContain(landlordName);
  });

  it('acentos e caracteres especiais saem corretos', async () => {
    const propertyAddress = 'Travessa São João, nº 7 – 2º andar, Çaçapava/SP (fundos) § “A”';
    const { pages } = await readPdf(await generate(validInput({ propertyAddress }), false));
    expect(allText(pages)).toContain('Travessa São João, nº 7 – 2º andar');
    expect(allText(pages)).toContain('§ “A”');
  });
});

describe(
  'contrato de aluguel: prévia esconde as cláusulas padrão e as assinaturas',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    // Marcadores ASCII de uma palavra (a quebra de linha não os parte).
    // R$ 19.753,08 = caução de 2 aluguéis de R$ 9.876,54.
    const HIDDEN = [
      'benfeitorias',
      'Getulio',
      'sublocar',
      'TESTEMUNHA',
      'R$ 9.876,54',
      'R$ 19.753,08',
      'vencido',
    ];
    const input = validInput({ rentAmount: 987_654 });

    it('nenhum marcador está em lugar nenhum do arquivo da prévia', async () => {
      expect(await markersFoundIn(await generate(input, true), HIDDEN)).toEqual([]);
    });

    it('controle: no PDF final, os mesmos marcadores são encontrados', async () => {
      expect(await markersFoundIn(await generate(input, false), HIDDEN)).toEqual(HIDDEN);
    });

    it('a prévia é idêntica byte a byte para quaisquer valores das cláusulas bloqueadas', async () => {
      const variants = [
        {},
        { rentAmount: 1, dueDay: 31, adjustmentIndex: 'ipca', guarantee: 'fiador' },
        { depositRents: 3 },
        { termMonths: 119, startDate: '2030-06-15', guarantee: 'sem-garantia', penaltyRents: 0 },
        { rentAmount: LONGEST_AMOUNT, adjustmentIndex: 'inpc', guarantee: 'seguro-fianca' },
      ];
      const hashes = new Set<string>();
      for (const v of variants) hashes.add(sha256(await generate(validInput(v), true)));
      expect(hashes.size).toBe(1);
    });
  },
);

describe('contrato de aluguel: pior entrada', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it.each(FILLERS.flatMap(([name, fill]) => [true, false].map((p) => [name, fill, p] as const)))(
    'todos os campos no limite (%s, prévia=%s) cabem no teto de páginas',
    async (_, fill, preview) => {
      const input = validInput({
        landlordName: fill(120),
        landlordDocument: CNPJ_ALPHANUMERIC,
        landlordAddress: fill(200),
        tenantName: fill(120),
        tenantDocument: CNPJ_ALPHANUMERIC,
        propertyAddress: fill(200),
        purpose: 'comercial',
        termMonths: 119,
        rentAmount: LONGEST_AMOUNT,
        dueDay: 30,
        guarantee: 'fiador',
        penaltyRents: 2,
        city: fill(60),
      });
      const { pages } = await readPdf(await generate(input, preview));
      expect(pages.length).toBeLessThanOrEqual(MAX_PAGES);
    },
  );
});

describe(
  'contrato de aluguel v1: PDF final congelado (caracterização)',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /*
     * Se este snapshot quebrar, o texto ou o layout da v1 mudou: suba `meta.version`
     * (pedidos antigos precisam continuar recebendo o mesmo documento).
     */
    it('texto, posição e fonte de cada linha do contrato de referência', async () => {
      const { pages } = await readPdf(await generate(validInput(), false));
      expect(layoutSnapshot(pages)).toMatchSnapshot();
    });
  },
);

describe('contrato de aluguel: registro', () => {
  it('versão 1, preço único, nome e descrição', () => {
    expect(templates.latest('contrato-de-aluguel')).toBe(contratoDeAluguel);
    expect(templates.get('contrato-de-aluguel', 1)).toBe(contratoDeAluguel);
    expect(contratoDeAluguel.meta).toMatchObject({
      id: 'contrato-de-aluguel',
      version: 1,
      priceCents: DOCUMENT_PRICE_CENTS,
      name: 'Contrato de aluguel',
    });
  });
});

describe(
  'contrato de aluguel: todas as combinações de opções',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /*
     * Teste de propriedade: finalidade × índice × garantia (a caução com 1, 2 e 3
     * aluguéis) × multa × vencimento (2 × 3 × 6 × 4 × 5 = 720 contratos). Os dias
     * 28 a 31 são a fronteira do "último dia do mês"; o dia 1 é o menor.
     */
    const GUARANTEE_OPTIONS: { guarantee: string; depositRents?: number }[] = [
      ...[1, 2, 3].map((depositRents) => ({ guarantee: 'caucao', depositRents })),
      ...GUARANTEES.filter((g) => g.value !== 'caucao').map((g) => ({ guarantee: g.value })),
    ];
    const ALL = combinations({
      purpose: PURPOSES.map((o) => o.value),
      adjustmentIndex: ADJUSTMENT_INDEXES.map((o) => o.value),
      guaranteeOption: GUARANTEE_OPTIONS,
      penaltyRents: [0, 1, 2, 3],
      dueDay: [1, 28, 29, 30, 31],
    }).map(({ guaranteeOption, ...rest }) => ({ ...guaranteeOption, ...rest }));

    it('o texto de toda combinação é bem formado (sem undefined, espaço ou pontuação dupla, parênteses vazios)', () => {
      const failures = ALL.flatMap((combo) =>
        textProblems(fullText(combo)).map((p) => `${JSON.stringify(combo)}: ${p}`),
      );
      expect(failures).toEqual([]);
    });

    it('toda combinação tem 10 cláusulas, cada uma com texto', () => {
      for (const combo of ALL) {
        const t = contratoDeAluguelText(parsed(combo));
        expect(t.clauses.map((c) => c.title)).toEqual([
          'DO OBJETO',
          'DO PRAZO',
          'DO ALUGUEL E DO PAGAMENTO',
          'DO REAJUSTE',
          'DOS ENCARGOS',
          'DO USO E DA CONSERVAÇÃO',
          'DAS BENFEITORIAS',
          'DA GARANTIA',
          'DA RESCISÃO E DA MULTA',
          'DO FORO',
        ]);
        for (const p of t.clauses.flatMap((c) => c.paragraphs)) expect(p.trim()).not.toBe('');
      }
    });

    it('"último dia do mês" aparece só nos vencimentos 29, 30 e 31', () => {
      for (const dueDay of [1, 28, 29, 30, 31]) {
        expect(fullText({ dueDay }).includes('último dia do mês'), `dia ${dueDay}`).toBe(
          dueDay > 28,
        );
      }
    });

    // PDF: um teste por opção de garantia (a caução com 1, 2 e 3 aluguéis), para cada um caber no timeout.
    it.each(GUARANTEE_OPTIONS)(
      'PDF final de cada combinação com garantia $guarantee ($depositRents aluguéis de caução): completo, bem formado e dentro do teto de páginas',
      async ({ guarantee, depositRents }) => {
        const combos = ALL.filter(
          (c) => c.guarantee === guarantee && c.depositRents === depositRents,
        );
        for (const combo of combos) {
          const { pages } = await readPdf(await generate(validInput(combo), false));
          const text = readableText(pages);
          const label = JSON.stringify(combo);
          expect(pages.length, label).toBeLessThanOrEqual(MAX_PAGES);
          expect(textProblems(text), label).toEqual([]);
          expect(text, label).toContain('CLÁUSULA 10ª – DO FORO');
          expect(text, label).toContain('TESTEMUNHA 2');
        }
      },
    );

    // Centenas de prévias em série: o prazo vem do `describe` (PDF_TEST_TIMEOUT_MS).
    it('a prévia de qualquer combinação da mesma finalidade é idêntica byte a byte', async () => {
      for (const purpose of PURPOSES.map((p) => p.value)) {
        const hashes = new Set<string>();
        for (const combo of ALL.filter((c) => c.purpose === purpose && c.dueDay !== 1)) {
          hashes.add(sha256(await generate(validInput(combo), true)));
        }
        expect(hashes.size, purpose).toBe(1);
      }
    });
  },
);

describe('contrato de aluguel: texto digitado com pontuação, aspas e parênteses no fim', () => {
  it.each([
    'Rua X, 1.',
    'Rua X, 1,',
    'Rua X, 1;',
    'Rua X, 1:',
    'Rua X, 1 .',
    'Rua X, 1...',
    'Rua X, 1 (fundos)',
    'Rua X, 1 (fundos).',
    'Rua “Das Flores”, 1',
    'Rua "Das Flores", 1.',
  ])('endereços do locador e do imóvel terminados em %j não quebram a frase', (address) => {
    const text = fullText({ landlordAddress: address, propertyAddress: address });
    expect(textProblems(text)).toEqual([]);
  });

  it.each(['São Paulo.', 'São Paulo,', 'São Paulo;', 'São Paulo/SP', 'São Paulo!', 'SP?'])(
    'cidade terminada em %j não duplica a pontuação de "Cidade, data."',
    (city) => {
      expect(textProblems(contratoDeAluguelText(parsed({ city })).place)).toEqual([]);
    },
  );

  it.each(['Exemplo Comércio Ltda.', 'Exemplo & Filhos S.A.', 'Fulano (espólio)'])(
    'nome terminado em pontuação ou parêntese (%j) sai bem formado na qualificação',
    (landlordName) => {
      const [landlord] = contratoDeAluguelText(
        parsed({ landlordName, landlordDocument: CNPJ_NUMERIC }),
      ).parties;
      expect(landlord?.qualification.startsWith(`${landlordName}, pessoa jurídica`)).toBe(true);
      expect(textProblems(landlord?.qualification ?? '')).toEqual([]);
    },
  );

  it.each(
    combinations({
      name: ['Fulano de Tal,', 'Fulano de Tal ;', 'Fulano de Tal:', 'Exemplo Ltda.,'],
      document: [CPF_A, CNPJ_NUMERIC],
    }),
  )(
    'nome $name ($document) sai bem formado na qualificação e na assinatura',
    ({ name, document }) => {
      const t = contratoDeAluguelText(
        parsed({
          landlordName: name,
          landlordDocument: document,
          tenantName: name,
          tenantDocument: document,
        }),
      );
      const clean = name.replace(/[\s,;:]+$/, '');
      expect(textProblems(t.parties.map((p) => p.qualification).join('\n'))).toEqual([]);
      expect(t.parties.every((p) => p.qualification.startsWith(`${clean}, `))).toBe(true);
      expect(t.signatures.slice(0, 2).map((s) => s.name)).toEqual([clean, clean]);
    },
  );

  it.each(['landlordName', 'tenantName', 'landlordAddress', 'propertyAddress', 'city'])(
    'recusa quebra de linha em campo de uma linha (%s)',
    (field) => {
      expect(issuesOf(validInput({ [field]: 'Linha 1\nLinha 2' }))[0]).toMatchObject({
        path: [field],
        message: 'Este campo não aceita quebra de linha.',
      });
    },
  );
});

describe('contrato de aluguel: CPF e CNPJ em cada parte', () => {
  it.each(
    combinations({ landlord: [CPF_A, CNPJ_NUMERIC], tenant: [CPF_B, CNPJ_ALPHANUMERIC] }).map(
      (c) => [c.landlord, c.tenant] as const,
    ),
  )('locador %s e locatário %s: qualificação PF/PJ e documento na assinatura', (l, t) => {
    const text = contratoDeAluguelText(parsed({ landlordDocument: l, tenantDocument: t }));
    const [landlord, tenant] = text.parties.map((p) => p.qualification);
    const isCpf = (d: string) => d.length === 14 && d.includes('-') && !d.includes('/');

    if (isCpf(l)) {
      expect(landlord).toBe(
        `Fulano de Tal Exemplo, inscrito(a) no CPF sob o nº ${l}, residente e domiciliado(a) em ` +
          'Rua das Acácias, 45, Centro, Campinas/SP.',
      );
    } else {
      expect(landlord).toBe(
        `Fulano de Tal Exemplo, pessoa jurídica inscrita no CNPJ sob o nº ${l}, com sede em ` +
          'Rua das Acácias, 45, Centro, Campinas/SP.',
      );
    }
    expect(tenant).toBe(
      isCpf(t)
        ? `Beltrana Exemplo da Silva, inscrito(a) no CPF sob o nº ${t}.`
        : `Beltrana Exemplo da Silva, pessoa jurídica inscrita no CNPJ sob o nº ${t}.`,
    );
    expect(text.signatures.slice(0, 2).map((s) => s.detail)).toEqual([
      `LOCADOR - ${isCpf(l) ? 'CPF' : 'CNPJ'} ${l}`,
      `LOCATÁRIO - ${isCpf(t) ? 'CPF' : 'CNPJ'} ${t}`,
    ]);
  });
});

describe(
  'contrato de aluguel: prévia esconde os valores escolhidos nas cláusulas bloqueadas',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /*
     * Valores do pedido que caem nas cláusulas bloqueadas: o aluguel por extenso
     * (R$ 9.876,54 = "nove mil, oitocentos e setenta e seis reais e cinquenta e quatro
     * centavos"), o mês de início, o prazo, o vencimento, o índice e a garantia.
     */
    const input = validInput({
      rentAmount: 987_654,
      startDate: '2030-06-15',
      termMonths: 47,
      dueDay: 17,
      adjustmentIndex: 'ipca',
      guarantee: 'seguro-fianca',
    });
    const HIDDEN = [
      'setenta',
      'cinquenta',
      'centavos',
      'junho',
      '47 meses',
      'dia 17',
      'IPCA',
      'seguro',
    ];

    it('nenhum desses valores está em lugar nenhum do arquivo da prévia', async () => {
      expect(await markersFoundIn(await generate(input, true), HIDDEN)).toEqual([]);
    });

    it('controle: no PDF final, os mesmos valores são encontrados', async () => {
      expect(await markersFoundIn(await generate(input, false), HIDDEN)).toEqual(HIDDEN);
    });
  },
);

describe('contrato de aluguel: pior entrada por garantia', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it.each(GUARANTEES.flatMap((g) => FILLERS.map(([name, fill]) => [g.value, name, fill] as const)))(
    'garantia %s com todos os campos no limite (%s) cabe no teto de páginas',
    async (guarantee, _, fill) => {
      const input = validInput({
        landlordName: fill(120),
        landlordDocument: CNPJ_ALPHANUMERIC,
        landlordAddress: fill(200),
        tenantName: fill(120),
        tenantDocument: CNPJ_ALPHANUMERIC,
        propertyAddress: fill(200),
        purpose: 'comercial',
        termMonths: 119,
        rentAmount: LONGEST_AMOUNT,
        dueDay: 31,
        adjustmentIndex: 'ipca',
        guarantee,
        penaltyRents: 3,
        city: fill(60),
      });
      const { pages } = await readPdf(await generate(input, false));
      expect(pages.length).toBeLessThanOrEqual(MAX_PAGES);
    },
  );
});

describe('contrato de aluguel: generate valida a entrada', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it('recusa chave extra também no generate (não só no schema)', async () => {
    await expect(generate(validInput({ email: 'x@example.com' }), false)).rejects.toThrow(ZodError);
  });

  it('recusa a entrada de outro documento (prestação de serviços)', async () => {
    const other = {
      clientName: 'Fulano de Tal Exemplo',
      clientDocument: CPF_A,
      providerName: 'Beltrana Exemplo da Silva',
      providerDocument: CPF_B,
      serviceDescription: 'Pintura',
      termMonths: 6,
      startDate: '2027-01-04',
      paymentSchedule: 'mensal',
      amount: 180_000,
      city: 'Belo Horizonte',
      signDate: '2026-12-20',
    };
    await expect(generate(other, false)).rejects.toThrow(ZodError);
  });
});
