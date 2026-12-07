import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { LOCKED_TEXT, MAX_PAGES } from '../../../src/domain/pdf';
import { templates } from '../../../src/templates';
import { prestacaoDeServicos } from '../../../src/templates/prestacao-de-servicos';
import {
  prestacaoDeServicosText,
  type PrestacaoDeServicosData,
} from '../../../src/templates/prestacao-de-servicos/render';
import {
  MAX_SERVICE_LINES,
  PAYMENT_SCHEDULES,
} from '../../../src/templates/prestacao-de-servicos/schema';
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

/** O campo de vencimento que cada forma de pagamento exige (o `check` cobra). */
const DUE_BY_SCHEDULE: Record<string, Record<string, unknown>> = {
  mensal: { dueDay: 5 },
  unico: { dueDate: '2027-03-15' },
  etapas: { paymentTerms: '50% na entrega do projeto e 50% na conclusão, por Pix' },
};

/**
 * Entrada como vem do formulário (com máscara). Dados fictícios. Trocar a forma
 * de pagamento troca também o campo de vencimento que ela exige.
 */
function validInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const paymentSchedule = String(overrides.paymentSchedule ?? 'mensal');
  return {
    clientName: 'Fulano de Tal Exemplo',
    clientDocument: CPF_A,
    providerName: 'Beltrana Exemplo da Silva',
    providerDocument: CPF_B,
    serviceDescription:
      'Manutenção elétrica preventiva do imóvel da Rua das Flores, 123.\n' +
      'Troca de disjuntores e revisão do quadro de distribuição.',
    termMonths: 6,
    startDate: '2027-01-04',
    paymentSchedule,
    amount: 180_000,
    paymentTerms: 'pagamento por Pix, com recibo',
    city: 'Belo Horizonte',
    signDate: '2026-12-20',
    ...DUE_BY_SCHEDULE[paymentSchedule],
    ...overrides,
  };
}

function without(field: string): Record<string, unknown> {
  const input = validInput();
  delete input[field];
  return input;
}

function parsed(overrides: Record<string, unknown> = {}): PrestacaoDeServicosData {
  return prestacaoDeServicos.schema.parse(validInput(overrides)) as PrestacaoDeServicosData;
}

function issuesOf(input: unknown) {
  const result = prestacaoDeServicos.schema.safeParse(input);
  expect(result.success).toBe(false);
  return result.success ? [] : result.error.issues;
}

const clauseText = (title: string, overrides: Record<string, unknown> = {}) =>
  prestacaoDeServicosText(parsed(overrides))
    .clauses.find((c) => c.title === title)
    ?.paragraphs.join('\n');

const generate = (input: Record<string, unknown>, preview: boolean) =>
  prestacaoDeServicos.generate(input, { preview, createdAt: CREATED_AT });

/** `n` linhas não vazias (ou seja, `n - 1` quebras de linha). */
const lines = (n: number, line = 'item') => Array.from({ length: n }, () => line).join('\n');

describe('prestação de serviços: schema', () => {
  it('aceita entrada válida e normaliza os documentos', () => {
    const data = parsed();
    expect(data.clientDocument).toBe('52998224725');
    expect(data.providerDocument).toBe('11144477735');
  });

  it('aceita CNPJ nas partes', () => {
    const data = parsed({ clientDocument: CNPJ_NUMERIC, providerDocument: CNPJ_ALPHANUMERIC });
    expect(data.clientDocument).toBe('11222333000181');
    expect(data.providerDocument).toBe('12ABC34501DE35');
  });

  it.each(['', '   ', null])(
    'condições de pagamento vazias (%j) viram ausentes',
    (paymentTerms) => {
      expect(parsed({ paymentTerms }).paymentTerms).toBeUndefined();
    },
  );

  it('condições de pagamento podem faltar', () => {
    expect(prestacaoDeServicos.schema.safeParse(without('paymentTerms')).success).toBe(true);
  });

  it.each(PAYMENT_SCHEDULES.map((s) => s.value))('aceita forma de pagamento %s', (value) => {
    expect(
      prestacaoDeServicos.schema.safeParse(validInput({ paymentSchedule: value })).success,
    ).toBe(true);
  });

  it.each([
    ['termMonths', 1],
    ['termMonths', 48],
    ['amount', 1],
    ['amount', 1_000_000_000],
    ['dueDay', 1],
    ['dueDay', 31],
    ['startDate', '2000-01-01'],
    ['signDate', '2100-12-31'],
    ['clientName', 'a'.repeat(120)],
    ['providerName', 'a'.repeat(120)],
    ['serviceDescription', 'a'.repeat(1000)],
    ['paymentTerms', 'a'.repeat(300)],
    ['city', 'a'.repeat(60)],
  ])('aceita %s no limite', (field, value) => {
    expect(prestacaoDeServicos.schema.safeParse(validInput({ [field]: value })).success).toBe(true);
  });

  it(`aceita descrição com exatamente ${MAX_SERVICE_LINES} linhas`, () => {
    const serviceDescription = lines(MAX_SERVICE_LINES);
    expect(parsed({ serviceDescription }).serviceDescription).toBe(serviceDescription);
  });

  it.each(Object.keys(validInput()).filter((k) => k !== 'paymentTerms'))(
    'recusa campo obrigatório ausente (%s)',
    (field) => {
      expect(issuesOf(without(field)).map((i) => i.path[0])).toContain(field);
    },
  );

  it.each([
    ['clientName', 'a'.repeat(121)],
    ['providerName', 'a'.repeat(121)],
    ['serviceDescription', 'a'.repeat(1001)],
    ['paymentTerms', 'a'.repeat(301)],
    ['city', 'a'.repeat(61)],
    ['serviceDescription', '   '],
    ['clientDocument', '529.982.247-24'],
    ['providerDocument', '11.222.333/0001-91'],
    ['termMonths', 0],
    ['termMonths', 49], // art. 598 do Código Civil: no máximo 4 anos
    ['termMonths', 2.5],
    ['amount', 0],
    ['amount', 1_000_000_001],
    ['startDate', '2027-02-29'],
    ['signDate', '1999-12-31'],
    ['paymentSchedule', 'semanal'],
    ['dueDay', 0],
    ['dueDay', 32],
    ['dueDay', 5.5],
    ['dueDate', '2027-02-30'],
    ['paymentTerms', 'pagar {sempre}'],
    ['city', 'Belo\nHorizonte'],
  ])('recusa %s inválido', (field, value) => {
    expect(issuesOf(validInput({ [field]: value }))[0]?.path).toEqual([field]);
  });

  it(`recusa descrição com mais de ${MAX_SERVICE_LINES} linhas (teto de páginas)`, () => {
    const issues = issuesOf(validInput({ serviceDescription: lines(MAX_SERVICE_LINES + 1) }));
    expect(issues[0]).toMatchObject({
      path: ['serviceDescription'],
      message: `Use no máximo ${MAX_SERVICE_LINES} linhas.`,
    });
  });

  it('linhas em branco contam (a normalização deixa no máximo uma entre parágrafos)', () => {
    const serviceDescription = Array.from({ length: 11 }, () => 'a').join('\n\n\n\n');
    expect(issuesOf(validInput({ serviceDescription }))[0]?.path).toEqual(['serviceDescription']);
  });

  it('recusa chave extra', () => {
    expect(issuesOf(validInput({ email: 'x@example.com' }))[0]?.code).toBe('unrecognized_keys');
  });

  it.each([
    ['mensal', { dueDay: '' }, 'dueDay', 'Obrigatório no pagamento mensal.'],
    ['unico', { dueDate: '' }, 'dueDate', 'Obrigatório na parcela única.'],
    ['etapas', { paymentTerms: '' }, 'paymentTerms', 'Obrigatório no pagamento por etapa.'],
  ])('pagamento %s exige o seu vencimento (%j)', (paymentSchedule, blank, field, message) => {
    expect(issuesOf(validInput({ paymentSchedule, ...blank }))).toEqual([
      expect.objectContaining({ path: [field], message }),
    ]);
  });

  it.each([
    ['unico', { dueDay: 5 }, 'dueDay', 'Deixe em branco: só vale no pagamento mensal.'],
    ['etapas', { dueDay: 5 }, 'dueDay', 'Deixe em branco: só vale no pagamento mensal.'],
    ['mensal', { dueDate: '2027-03-15' }, 'dueDate', 'Deixe em branco: só vale na parcela única.'],
    ['etapas', { dueDate: '2027-03-15' }, 'dueDate', 'Deixe em branco: só vale na parcela única.'],
  ])(
    'pagamento %s recusa o vencimento de outra forma (%j)',
    (paymentSchedule, extra, field, message) => {
      expect(issuesOf(validInput({ paymentSchedule, ...extra }))).toEqual([
        expect.objectContaining({ path: [field], message }),
      ]);
    },
  );

  it.each(['mensal', 'unico'])(
    'condições de pagamento continuam opcionais no pagamento %s',
    (s) => {
      expect(parsed({ paymentSchedule: s, paymentTerms: '' }).paymentTerms).toBeUndefined();
    },
  );
});

describe('prestação de serviços: texto', () => {
  it('qualifica PF e PJ sem endereço', () => {
    const t = prestacaoDeServicosText(
      parsed({ providerName: 'Exemplo Serviços Ltda.', providerDocument: CNPJ_NUMERIC }),
    );
    expect(t.parties.map((p) => p.qualification)).toEqual([
      'Fulano de Tal Exemplo, inscrito(a) no CPF sob o nº 529.982.247-25.',
      'Exemplo Serviços Ltda., pessoa jurídica inscrita no CNPJ sob o nº 11.222.333/0001-81.',
    ]);
  });

  it('o objeto traz a descrição como foi digitada, com as quebras de linha', () => {
    expect(prestacaoDeServicosText(parsed()).clauses[0]?.paragraphs[1]).toBe(
      'Manutenção elétrica preventiva do imóvel da Rua das Flores, 123.\n' +
        'Troca de disjuntores e revisão do quadro de distribuição.',
    );
  });

  it.each([
    [
      'unico',
      'o valor total de R$ 1.800,00 (mil e oitocentos reais), em parcela única, até 15 de março de 2027.',
    ],
    [
      'mensal',
      'o valor mensal de R$ 1.800,00 (mil e oitocentos reais), enquanto este contrato estiver em ' +
        'vigor, até o dia 5 de cada mês.',
    ],
    [
      'etapas',
      'o valor total de R$ 1.800,00 (mil e oitocentos reais), em parcelas pagas à medida que cada ' +
        'etapa dos serviços for concluída, nas datas e condições abaixo.',
    ],
  ])('forma de pagamento %s, com o vencimento explícito', (paymentSchedule, expected) => {
    expect(clauseText('DO VALOR E DO PAGAMENTO', { paymentSchedule })).toContain(
      `Pelos serviços, o CONTRATANTE pagará ao CONTRATADO ${expected}`,
    );
  });

  it('pagamento por etapa traz as condições logo depois', () => {
    expect(clauseText('DO VALOR E DO PAGAMENTO', { paymentSchedule: 'etapas' })).toContain(
      'nas datas e condições abaixo.\nCondições de pagamento: 50% na entrega do projeto e 50% na ' +
        'conclusão, por Pix.',
    );
  });

  it('vencimento mensal depois do dia 28 explica os meses sem esse dia', () => {
    expect(clauseText('DO VALOR E DO PAGAMENTO', { dueDay: 31 })).toContain(
      'até o dia 31 de cada mês (ou no último dia do mês, se o mês não tiver esse dia).',
    );
    expect(clauseText('DO VALOR E DO PAGAMENTO', { dueDay: 28 })).not.toContain('último dia');
  });

  it('parcela única com vencimento no dia 1º', () => {
    expect(
      clauseText('DO VALOR E DO PAGAMENTO', { paymentSchedule: 'unico', dueDate: '2027-01-01' }),
    ).toContain('em parcela única, até 1º de janeiro de 2027.');
  });

  it('condições de pagamento com ponto final, sem duplicar', () => {
    expect(clauseText('DO VALOR E DO PAGAMENTO')).toContain(
      'Condições de pagamento: pagamento por Pix, com recibo.',
    );
    expect(clauseText('DO VALOR E DO PAGAMENTO', { paymentTerms: 'à vista.' })).toContain(
      'Condições de pagamento: à vista.\n',
    );
  });

  it('sem condições de pagamento, a frase não aparece', () => {
    expect(clauseText('DO VALOR E DO PAGAMENTO', { paymentTerms: '' })).not.toContain(
      'Condições de pagamento',
    );
  });

  it('prazo com o limite do art. 598 e singular em 1 mês', () => {
    expect(clauseText('DO PRAZO')).toContain(
      'vigora pelo prazo de 6 meses, a partir de 4 de janeiro de 2027.',
    );
    expect(clauseText('DO PRAZO', { termMonths: 1 })).toContain('pelo prazo de 1 mês,');
    expect(clauseText('DO PRAZO')).toContain('art. 598 do Código Civil');
  });

  it('foro na cidade da assinatura, sem duplicar a pontuação', () => {
    expect(clauseText('DO FORO', { city: 'Belo Horizonte.' })).toBe(
      'Fica eleito o foro da comarca de Belo Horizonte para resolver as questões decorrentes deste contrato.',
    );
  });

  it('cláusula de independência (sem vínculo empregatício)', () => {
    expect(clauseText('DA INDEPENDÊNCIA DAS PARTES')).toContain('não cria vínculo empregatício');
  });

  it('assinaturas: contratante, contratado e duas testemunhas', () => {
    expect(prestacaoDeServicosText(parsed()).signatures).toEqual([
      { name: 'Fulano de Tal Exemplo', detail: 'CONTRATANTE - CPF 529.982.247-25' },
      { name: 'Beltrana Exemplo da Silva', detail: 'CONTRATADO - CPF 111.444.777-35' },
      { name: 'TESTEMUNHA 1', detail: 'Nome e CPF:' },
      { name: 'TESTEMUNHA 2', detail: 'Nome e CPF:' },
    ]);
  });
});

describe('prestação de serviços: PDF', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it('PDF final contém todo o texto e as assinaturas, sem marca d’água nem caixa', async () => {
    const { doc, pages } = await readPdf(await generate(validInput(), false));
    const text = contentText(pages);
    const t = prestacaoDeServicosText(parsed());
    const paragraphs = t.clauses.flatMap((c) => c.paragraphs);
    // A descrição tem quebra de linha: no PDF ela vira linhas separadas (unidas por espaço).
    for (const p of [...paragraphs, t.closing, t.place, t.intro]) {
      expect(text).toContain(p.replace(/\n/g, ' '));
    }
    expect(text).toContain('CLÁUSULA 8ª – DO FORO');
    expect(text).toContain('CONTRATADO - CPF 111.444.777-35');
    expect(text).not.toContain(LOCKED_TEXT);
    expect(pages.flatMap((p) => p.rects)).toEqual([]);
    expect(pages.flatMap(watermarks)).toEqual([]);
    expect(doc.getTitle()).toBe('Contrato de prestação de serviços');
  });

  it('prévia: marca d’água, duas caixas, partes, objeto e local/data', async () => {
    const { pages } = await readPdf(await generate(validInput(), true));
    const text = allText(pages);
    expect(watermarks(pages[0]!).length).toBeGreaterThan(0);
    expect(pages.flatMap((p) => p.rects)).toHaveLength(2);
    expect(text).toContain('CLÁUSULA 1ª – DO OBJETO');
    expect(text).toContain('Troca de disjuntores');
    expect(text).toContain('Belo Horizonte, 20 de dezembro de 2026.');
    expect(text).not.toContain('CLÁUSULA 2ª');
  });

  it('texto que parece comando de PDF sai literal', async () => {
    const serviceDescription = ') Tj ET BT /F1 99 Tf (x) Tj \\( endstream %%EOF';
    const { pages } = await readPdf(await generate(validInput({ serviceDescription }), false));
    expect(allText(pages)).toContain(serviceDescription);
  });
});

describe(
  'prestação de serviços: prévia esconde as cláusulas padrão e as assinaturas',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    const HIDDEN = [
      'autonomia',
      'sigilo',
      'comarca',
      'TESTEMUNHA',
      'R$ 9.876,54',
      'Zzqcondicao',
      'dia 17',
    ];
    const input = validInput({
      amount: 987_654,
      paymentTerms: 'Zzqcondicao combinada',
      dueDay: 17,
    });

    it('nenhum marcador está em lugar nenhum do arquivo da prévia', async () => {
      expect(await markersFoundIn(await generate(input, true), HIDDEN)).toEqual([]);
    });

    it('controle: no PDF final, os mesmos marcadores são encontrados', async () => {
      expect(await markersFoundIn(await generate(input, false), HIDDEN)).toEqual(HIDDEN);
    });

    it('a prévia é idêntica byte a byte para quaisquer valores das cláusulas bloqueadas', async () => {
      const variants = [
        {},
        { amount: 1, paymentSchedule: 'unico', paymentTerms: '', dueDate: '2100-12-31' },
        { dueDay: 31 },
        { termMonths: 48, startDate: '2031-03-31', paymentSchedule: 'etapas' },
        { amount: LONGEST_AMOUNT, paymentTerms: 'W'.repeat(300) },
      ];
      const hashes = new Set<string>();
      for (const v of variants) hashes.add(sha256(await generate(validInput(v), true)));
      expect(hashes.size).toBe(1);
    });
  },
);

describe('prestação de serviços: pior entrada', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  /** Descrição no limite de linhas e de caracteres. */
  const description = (fill: (n: number) => string) =>
    Array.from({ length: MAX_SERVICE_LINES }, () => fill(48)).join('\n');

  it.each(
    PAYMENT_SCHEDULES.flatMap((s) =>
      FILLERS.flatMap(([name, fill]) =>
        [true, false].map((p) => [s.value, name, fill, p] as const),
      ),
    ),
  )(
    'pagamento %s com todos os campos no limite (%s, prévia=%s) cabe no teto de páginas',
    async (paymentSchedule, _, fill, preview) => {
      const input = validInput({
        paymentSchedule,
        clientName: fill(120),
        clientDocument: CNPJ_ALPHANUMERIC,
        providerName: fill(120),
        providerDocument: CNPJ_ALPHANUMERIC,
        serviceDescription: description(fill),
        termMonths: 48,
        amount: LONGEST_AMOUNT,
        paymentTerms: fill(300),
        ...(paymentSchedule === 'mensal' ? { dueDay: 31 } : {}),
        city: fill(60),
      });
      const { pages } = await readPdf(await generate(input, preview));
      expect(pages.length).toBeLessThanOrEqual(MAX_PAGES);
    },
  );

  it('descrição de 1.000 caracteres sem espaço cabe no teto de páginas', async () => {
    const { pages } = await readPdf(
      await generate(validInput({ serviceDescription: 'W'.repeat(1000) }), false),
    );
    expect(pages.length).toBeLessThanOrEqual(MAX_PAGES);
  });
});

describe(
  'prestação de serviços v1: PDF final congelado (caracterização)',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /* Se este snapshot quebrar, o texto ou o layout da v1 mudou: suba `meta.version`. */
    it('texto, posição e fonte de cada linha do contrato de referência', async () => {
      const { pages } = await readPdf(await generate(validInput(), false));
      expect(layoutSnapshot(pages)).toMatchSnapshot();
    });
  },
);

describe('prestação de serviços: registro', () => {
  it('versão 1, preço único, nome', () => {
    expect(templates.latest('prestacao-de-servicos')).toBe(prestacaoDeServicos);
    expect(templates.get('prestacao-de-servicos', 1)).toBe(prestacaoDeServicos);
    expect(prestacaoDeServicos.meta).toMatchObject({
      id: 'prestacao-de-servicos',
      version: 1,
      priceCents: DOCUMENT_PRICE_CENTS,
      name: 'Contrato de prestação de serviços',
    });
  });
});

describe(
  'prestação de serviços: todas as combinações de opções',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /*
     * Teste de propriedade: forma de pagamento com o seu vencimento × condições de
     * pagamento (ausente ou digitada com cada final possível) × prazo no singular e
     * no plural. Por etapa sem condições não existe (o `check` recusa).
     */
    const PAYMENT_TERMS = [
      '',
      'por Pix',
      'por Pix.',
      'por Pix,',
      'por Pix;',
      'por Pix:',
      'por Pix (à vista)',
      'por Pix (à vista).',
      'por "Pix"',
      'por “Pix”.',
      'por Pix!',
      '50% na assinatura e 50% na entrega...',
    ];
    const DUE_OPTIONS: { paymentSchedule: string; dueDay?: number; dueDate?: string }[] = [
      ...[1, 28, 29, 31].map((dueDay) => ({ paymentSchedule: 'mensal', dueDay })),
      ...['2027-01-01', '2027-12-31'].map((dueDate) => ({ paymentSchedule: 'unico', dueDate })),
      { paymentSchedule: 'etapas' },
    ];
    const ALL = combinations({ due: DUE_OPTIONS, paymentTerms: PAYMENT_TERMS, termMonths: [1, 48] })
      .filter((c) => !(c.due.paymentSchedule === 'etapas' && c.paymentTerms === ''))
      .map(({ due, ...rest }) => ({ ...due, ...rest }));

    const fullText = (overrides: Record<string, unknown>) => {
      const t = prestacaoDeServicosText(parsed(overrides));
      return [
        t.title,
        ...t.parties.map((p) => p.qualification),
        t.intro,
        ...t.clauses.flatMap((c) => c.paragraphs),
        t.closing,
        t.place,
      ].join('\n');
    };

    it('o texto de toda combinação é bem formado (sem undefined, espaço ou pontuação dupla, parênteses vazios)', () => {
      const failures = ALL.flatMap((combo) =>
        textProblems(fullText(combo)).map((p) => `${JSON.stringify(combo)}: ${p}`),
      );
      expect(failures).toEqual([]);
    });

    it.each(PAYMENT_TERMS.filter((t) => t !== ''))(
      'condições de pagamento %j terminam em uma única pontuação final',
      (paymentTerms) => {
        const paragraph = prestacaoDeServicosText(parsed({ paymentTerms }))
          .clauses.flatMap((c) => c.paragraphs)
          .find((p) => p.startsWith('Condições de pagamento:'));
        expect(paragraph).toMatch(/[^.,;:][.!?]["”)]?$|[^.]\.\.\.$/);
      },
    );

    it('toda combinação tem 8 cláusulas e o pagamento tem data de referência para o atraso', () => {
      for (const combo of ALL) {
        const t = prestacaoDeServicosText(parsed(combo));
        const label = JSON.stringify(combo);
        expect(t.clauses).toHaveLength(8);
        const payment = t.clauses[2]?.paragraphs.join(' ') ?? '';
        expect(payment.includes('Condições de pagamento'), label).toBe(combo.paymentTerms !== '');
        if (combo.paymentSchedule === 'mensal') {
          expect(payment, label).toContain(`até o dia ${combo.dueDay} de cada mês`);
          expect(payment.includes('último dia do mês'), label).toBe((combo.dueDay ?? 0) > 28);
        }
        if (combo.paymentSchedule === 'unico')
          expect(payment, label).toMatch(/parcela única, até \d/);
        expect(payment, label).toContain('O atraso no pagamento');
      }
    });

    it('a combinação inválida (por etapa sem condições) é recusada', () => {
      expect(
        issuesOf(validInput({ paymentSchedule: 'etapas', paymentTerms: '' }))[0]?.path,
      ).toEqual(['paymentTerms']);
    });

    it.each(PAYMENT_SCHEDULES.map((s) => s.value))(
      'PDF final de cada combinação com pagamento %s: completo, bem formado e dentro do teto de páginas',
      async (paymentSchedule) => {
        for (const combo of ALL.filter((c) => c.paymentSchedule === paymentSchedule)) {
          const { pages } = await readPdf(await generate(validInput(combo), false));
          const text = readableText(pages);
          const label = JSON.stringify(combo);
          expect(pages.length, label).toBeLessThanOrEqual(MAX_PAGES);
          expect(textProblems(text), label).toEqual([]);
          expect(text, label).toContain('CLÁUSULA 8ª – DO FORO');
          expect(text, label).toContain('TESTEMUNHA 2');
        }
      },
    );

    it('a prévia de qualquer combinação é idêntica byte a byte', async () => {
      const hashes = new Set<string>();
      for (const combo of ALL) hashes.add(sha256(await generate(validInput(combo), true)));
      expect(hashes.size).toBe(1);
    });
  },
);

describe(
  'prestação de serviços: descrição do serviço com quebras de linha e pontuação',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    it.each([
      ['linhas em branco entre parágrafos', 'Etapa 1: projeto.\n\nEtapa 2: execução.'],
      ['termina em ponto', 'Pintura da sala.'],
      ['termina em parêntese', 'Pintura da sala (duas demãos)'],
      ['termina em aspas', 'Pintura na cor “Gelo”'],
      ['lista com hífen', '- pintura\n- limpeza\n- entrega das chaves'],
      ['quebra de linha do Windows', 'Linha 1\r\nLinha 2\r\nLinha 3'],
    ])('%s: sai no PDF final, linha a linha, sem texto quebrado', async (_, serviceDescription) => {
      const { pages } = await readPdf(await generate(validInput({ serviceDescription }), false));
      const text = readableText(pages);
      for (const line of serviceDescription.split(/\r?\n/).filter((l) => l.trim() !== '')) {
        expect(text).toContain(line);
      }
      expect(textProblems(text)).toEqual([]);
    });

    it('quebra de linha do Windows (\\r\\n) é normalizada para \\n', () => {
      expect(parsed({ serviceDescription: 'Linha 1\r\nLinha 2' }).serviceDescription).toBe(
        'Linha 1\nLinha 2',
      );
    });

    it.each(['clientName', 'providerName', 'paymentTerms'])(
      'recusa quebra de linha em campo de uma linha (%s)',
      (field) => {
        expect(issuesOf(validInput({ [field]: 'Linha 1\nLinha 2' }))[0]).toMatchObject({
          path: [field],
          message: 'Este campo não aceita quebra de linha.',
        });
      },
    );

    it.each(['Belo Horizonte.', 'Belo Horizonte,', 'Belo Horizonte;', 'Belo Horizonte!', 'BH?'])(
      'cidade terminada em %j não duplica a pontuação no foro nem no local/data',
      (city) => {
        const t = prestacaoDeServicosText(parsed({ city }));
        expect(textProblems(t.place)).toEqual([]);
        expect(textProblems(t.clauses.at(-1)?.paragraphs.join(' ') ?? '')).toEqual([]);
      },
    );
  },
);

describe('prestação de serviços: nomes terminados em pontuação', () => {
  it.each(['Fulano de Tal,', 'Fulano de Tal ;', 'Fulano de Tal:', 'Exemplo Serviços Ltda.'])(
    'nome %j sai bem formado na qualificação, no texto e na assinatura',
    (name) => {
      const t = prestacaoDeServicosText(parsed({ clientName: name, providerName: name }));
      const clean = name.replace(/[\s,;:]+$/, '');
      const all = [...t.parties.map((p) => p.qualification), t.intro].join('\n');
      expect(textProblems(all)).toEqual([]);
      expect(t.parties[0]?.qualification.startsWith(`${clean}, inscrito(a)`)).toBe(true);
      expect(t.signatures.slice(0, 2).map((s) => s.name)).toEqual([clean, clean]);
    },
  );
});

describe('prestação de serviços: CPF e CNPJ em cada parte', () => {
  it.each(
    combinations({ client: [CPF_A, CNPJ_NUMERIC], provider: [CPF_B, CNPJ_ALPHANUMERIC] }).map(
      (c) => [c.client, c.provider] as const,
    ),
  )('contratante %s e contratado %s: qualificação PF/PJ e documento na assinatura', (c, p) => {
    const text = prestacaoDeServicosText(parsed({ clientDocument: c, providerDocument: p }));
    const isCpf = (d: string) => !d.includes('/');
    const qualify = (name: string, d: string) =>
      isCpf(d)
        ? `${name}, inscrito(a) no CPF sob o nº ${d}.`
        : `${name}, pessoa jurídica inscrita no CNPJ sob o nº ${d}.`;

    expect(text.parties.map((x) => x.qualification)).toEqual([
      qualify('Fulano de Tal Exemplo', c),
      qualify('Beltrana Exemplo da Silva', p),
    ]);
    expect(text.signatures.slice(0, 2).map((s) => s.detail)).toEqual([
      `CONTRATANTE - ${isCpf(c) ? 'CPF' : 'CNPJ'} ${c}`,
      `CONTRATADO - ${isCpf(p) ? 'CPF' : 'CNPJ'} ${p}`,
    ]);
  });
});

describe(
  'prestação de serviços: prévia esconde os valores das cláusulas bloqueadas',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /*
     * O objeto (descrição do serviço) é a 1ª cláusula e fica VISÍVEL na prévia, por
     * desenho: a pessoa confere o que digitou. O que é bloqueado: valor por extenso,
     * prazo, início, forma e condições de pagamento e o foro.
     */
    const input = validInput({
      amount: 987_654,
      termMonths: 47,
      startDate: '2031-06-02',
      paymentSchedule: 'etapas',
      paymentTerms: 'Zzqcondicao combinada',
      city: 'Zzqcidade',
    });
    const HIDDEN = ['setenta', 'centavos', 'junho', '47 meses', 'etapa', 'Zzqcondicao', 'comarca'];

    it('nenhum desses valores está em lugar nenhum do arquivo da prévia', async () => {
      expect(await markersFoundIn(await generate(input, true), HIDDEN)).toEqual([]);
    });

    it('controle: no PDF final, os mesmos valores são encontrados', async () => {
      expect(await markersFoundIn(await generate(input, false), HIDDEN)).toEqual(HIDDEN);
    });

    it('a descrição do serviço (1ª cláusula) aparece na prévia', async () => {
      const { pages } = await readPdf(await generate(input, true));
      expect(allText(pages)).toContain('Troca de disjuntores e revisão do quadro de distribuição.');
    });
  },
);

describe(
  'prestação de serviços: generate valida a entrada',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    it('recusa chave extra também no generate (não só no schema)', async () => {
      await expect(generate(validInput({ rentAmount: 100 }), false)).rejects.toThrow(ZodError);
    });

    it('recusa a entrada de outro documento (declaração de residência)', async () => {
      const other = {
        declarantName: 'Fulano de Tal Exemplo',
        declarantCpf: CPF_A,
        address: 'Rua das Flores, 123',
        cep: '01310-100',
        city: 'São Paulo',
        date: '2026-12-03',
      };
      await expect(generate(other, false)).rejects.toThrow(ZodError);
    });

    it(`recusa descrição com ${MAX_SERVICE_LINES + 1} linhas também no generate`, async () => {
      await expect(
        generate(validInput({ serviceDescription: lines(MAX_SERVICE_LINES + 1) }), false),
      ).rejects.toThrow(ZodError);
    });
  },
);
