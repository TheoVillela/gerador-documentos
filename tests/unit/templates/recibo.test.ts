import { afterEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { ZodError } from 'zod';
import { PdfBuilder, WATERMARK_TEXT } from '../../../src/domain/pdf';
import { templates } from '../../../src/templates';
import { recibo } from '../../../src/templates/recibo';
import { reciboParagraphs, type ReciboData } from '../../../src/templates/recibo/render';
import { PAYMENT_METHODS } from '../../../src/templates/recibo/schema';
import { bodyTexts, readPdf, type PageContent } from '../domain/pdf/helpers/pdf-reader';

/*
 * Dados fictícios: nomes e endereço inventados; CPFs e CNPJs com dígito
 * verificador válido, mas sem relação com pessoas ou empresas reais.
 */
const CPF_PAYER = '529.982.247-25';
const CPF_RECEIVER = '111.444.777-35';
const CNPJ_NUMERIC = '11.222.333/0001-81';
const CNPJ_ALPHANUMERIC = '12.ABC.345/01DE-35';

/** Sem relógio real: data fixa, em segundos inteiros (precisão da data no PDF). */
const CREATED_AT = new Date('2026-12-03T15:00:00Z');

/** Entrada como vem do formulário (com máscara). */
function validInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    payerName: 'Fulano de Tal Exemplo',
    payerDocument: CPF_PAYER,
    receiverName: 'Beltrana Exemplo da Silva',
    receiverDocument: CPF_RECEIVER,
    amount: 150_000,
    description: 'aluguel de dezembro de 2026 do imóvel da Rua das Flores, 123',
    paymentMethod: 'pix',
    city: 'São Paulo',
    date: '2026-12-03',
    ...overrides,
  };
}

/** Entrada válida sem um dos campos (campo ausente, não vazio). */
function without(field: string): Record<string, unknown> {
  const input = validInput();
  delete input[field];
  return input;
}

/** Dados já validados (saída do schema), para testar o texto direto. */
function parsed(overrides: Record<string, unknown> = {}): ReciboData {
  return recibo.schema.parse(validInput(overrides)) as ReciboData;
}

function issuesOf(input: unknown) {
  const result = recibo.schema.safeParse(input);
  expect(result.success).toBe(false);
  return result.success ? [] : result.error.issues;
}

/** Todo o texto do corpo (sem marca d'água), em ordem, unido por espaço. */
const allText = (pages: PageContent[]) =>
  pages.flatMap((p) => bodyTexts(p).map((t) => t.text)).join(' ');
const watermarks = (page: PageContent) => page.texts.filter((t) => t.text === WATERMARK_TEXT);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('recibo: schema', () => {
  describe('aceita', () => {
    it('entrada válida completa e normaliza CPF para 11 dígitos', () => {
      const data = parsed();
      expect(data.payerDocument).toBe('52998224725');
      expect(data.receiverDocument).toBe('11144477735');
    });

    it('CNPJ numérico de quem recebe, normalizado para 14 caracteres', () => {
      expect(parsed({ receiverDocument: CNPJ_NUMERIC }).receiverDocument).toBe('11222333000181');
    });

    it('CNPJ alfanumérico em minúsculas, normalizado para maiúsculas', () => {
      expect(parsed({ receiverDocument: '12.abc.345/01de-35' }).receiverDocument).toBe(
        '12ABC34501DE35',
      );
    });

    it('sem o documento de quem paga (campo ausente)', () => {
      const input = without('payerDocument');
      const result = recibo.schema.safeParse(input);
      expect(result.success).toBe(true);
      expect((result.data as ReciboData).payerDocument).toBeUndefined();
    });

    it.each([
      ['vazio', ''],
      ['só espaços', '   '],
      ['null', null],
    ])('documento de quem paga %s vira ausente', (_, payerDocument) => {
      expect(parsed({ payerDocument }).payerDocument).toBeUndefined();
    });

    it.each(PAYMENT_METHODS.map((m) => m.value))('forma de pagamento "%s"', (paymentMethod) => {
      expect(recibo.schema.safeParse(validInput({ paymentMethod })).success).toBe(true);
    });

    it.each(['2000-01-01', '2100-12-31'])('data no limite (%s)', (date) => {
      expect(recibo.schema.safeParse(validInput({ date })).success).toBe(true);
    });

    it('valor mínimo de 1 centavo', () => {
      expect(recibo.schema.safeParse(validInput({ amount: 1 })).success).toBe(true);
    });

    it('valor máximo de R$ 10.000.000,00', () => {
      expect(recibo.schema.safeParse(validInput({ amount: 1_000_000_000 })).success).toBe(true);
    });

    it.each([
      ['payerName', 120],
      ['receiverName', 120],
      ['description', 300],
      ['city', 60],
    ])('%s com exatamente %i caracteres', (field, max) => {
      expect(recibo.schema.safeParse(validInput({ [field]: 'a'.repeat(max) })).success).toBe(true);
    });

    it('acentos e pontuação comum no texto', () => {
      const description = 'serviço de manutenção (elétrica) - nº 12; 50% à vista & "saldo" em 2x';
      expect(parsed({ description }).description).toBe(description);
    });
  });

  describe('recusa', () => {
    it.each([
      'payerName',
      'receiverName',
      'receiverDocument',
      'amount',
      'description',
      'paymentMethod',
      'city',
      'date',
    ])('campo obrigatório ausente (%s)', (field) => {
      const input = without(field);
      const issues = issuesOf(input);
      expect(issues.map((i) => i.path[0])).toContain(field);
    });

    it.each(['payerName', 'receiverName', 'description', 'city'])(
      'texto obrigatório só com espaços (%s)',
      (field) => {
        expect(issuesOf(validInput({ [field]: '   ' }))[0]?.message).toBe('Campo obrigatório.');
      },
    );

    it.each([
      ['payerName', 121],
      ['receiverName', 121],
      ['description', 301],
      ['city', 61],
    ])('%s acima do limite (%i caracteres)', (field, length) => {
      expect(issuesOf(validInput({ [field]: 'a'.repeat(length) }))[0]?.path).toEqual([field]);
    });

    it('CPF de quem recebe com dígito verificador errado', () => {
      const issues = issuesOf(validInput({ receiverDocument: '529.982.247-24' }));
      expect(issues[0]).toMatchObject({
        path: ['receiverDocument'],
        message: 'CPF ou CNPJ inválido.',
      });
    });

    it('CNPJ de quem recebe com dígito verificador errado', () => {
      const issues = issuesOf(validInput({ receiverDocument: '11.222.333/0001-91' }));
      expect(issues[0]?.path).toEqual(['receiverDocument']);
    });

    it('documento de quem paga preenchido com CPF inválido (opcional não é "qualquer coisa")', () => {
      const issues = issuesOf(validInput({ payerDocument: '111.111.111-11' }));
      expect(issues[0]?.path).toEqual(['payerDocument']);
    });

    it('documento com tamanho que não é CPF nem CNPJ', () => {
      const issues = issuesOf(validInput({ receiverDocument: '1234567890123' }));
      expect(issues[0]?.path).toEqual(['receiverDocument']);
    });

    it.each([
      ['zero', 0],
      ['negativo', -100],
      ['fracionário', 150.5],
      ['acima do máximo', 1_000_000_001],
      ['texto', '1500,00'],
      ['NaN', Number.NaN],
    ])('valor inválido (%s)', (_, amount) => {
      expect(issuesOf(validInput({ amount }))[0]?.path).toEqual(['amount']);
    });

    it.each([
      ['antes de 2000', '1999-12-31'],
      ['depois de 2100', '2101-01-01'],
      ['30 de fevereiro', '2026-02-30'],
      ['mês 13', '2026-13-01'],
      ['formato brasileiro', '03/12/2026'],
    ])('data impossível ou fora do intervalo (%s)', (_, date) => {
      expect(issuesOf(validInput({ date }))[0]?.path).toEqual(['date']);
    });

    it.each(['bitcoin', 'PIX', 'Pix', ''])(
      'forma de pagamento desconhecida (%j)',
      (paymentMethod) => {
        const issues = issuesOf(validInput({ paymentMethod }));
        expect(issues[0]?.path).toEqual(['paymentMethod']);
      },
    );

    it('chave extra (nada de dado a mais no pedido)', () => {
      const issues = issuesOf(validInput({ email: 'fulano@example.com' }));
      expect(issues[0]?.code).toBe('unrecognized_keys');
    });

    it.each([
      ['emoji', 'Fulano 😀'],
      ['tag HTML', '<script>alert(1)</script>'],
      ['quebra de linha', 'Fulano\nde Tal'],
      ['caractere de controle', 'Fulano\u0007'],
      ['outro alfabeto', 'Фулано'],
      ['marca combinante solta (zalgo)', 'Fulano̶'],
    ])('caractere fora da lista permitida no nome (%s)', (_, payerName) => {
      expect(issuesOf(validInput({ payerName }))[0]?.path).toEqual(['payerName']);
    });

    it('caractere fora da lista permitida na descrição', () => {
      const issues = issuesOf(validInput({ description: 'aluguel {dezembro}' }));
      expect(issues[0]?.path).toEqual(['description']);
    });
  });
});

describe('recibo: texto (caracterização)', () => {
  it('quem recebe com CPF escreve na primeira pessoa do singular', () => {
    expect(reciboParagraphs(parsed())).toEqual([
      'Recebi de Fulano de Tal Exemplo, CPF 529.982.247-25, a importância de R$ 1.500,00 ' +
        '(mil e quinhentos reais), referente ao pagamento de aluguel de dezembro de 2026 do imóvel da ' +
        'Rua das Flores, 123.',
      'Forma de pagamento: Pix.',
      'Para maior clareza, firmo o presente recibo, dando plena quitação do valor acima.',
      'São Paulo, 3 de dezembro de 2026.',
    ]);
  });

  it('quem recebe com CNPJ (empresa) escreve no plural', () => {
    const data = parsed({
      receiverName: 'Exemplo Serviços Ltda.',
      receiverDocument: CNPJ_ALPHANUMERIC,
      payerDocument: CNPJ_NUMERIC,
      amount: 250_050,
      description: 'manutenção elétrica do mês de novembro',
      paymentMethod: 'transferencia',
      city: 'Belo Horizonte',
      date: '2026-11-01',
    });
    expect(reciboParagraphs(data)).toEqual([
      'Recebemos de Fulano de Tal Exemplo, CNPJ 11.222.333/0001-81, a importância de ' +
        'R$ 2.500,50 (dois mil e quinhentos reais e cinquenta centavos), referente ao pagamento de ' +
        'manutenção elétrica do mês de novembro.',
      'Forma de pagamento: Transferência bancária.',
      'Para maior clareza, firmamos o presente recibo, dando plena quitação do valor acima.',
      'Belo Horizonte, 1º de novembro de 2026.',
    ]);
  });

  it('sem documento de quem paga, o nome vai direto para "a importância"', () => {
    const [first] = reciboParagraphs(parsed({ payerDocument: '' }));
    expect(first).toBe(
      'Recebi de Fulano de Tal Exemplo a importância de R$ 1.500,00 (mil e quinhentos reais), ' +
        'referente ao pagamento de aluguel de dezembro de 2026 do imóvel da Rua das Flores, 123.',
    );
  });

  it('descrição feminina não pede crase ("ao pagamento de" não depende do gênero)', () => {
    const [first] = reciboParagraphs(parsed({ description: 'taxa de condomínio de março' }));
    expect(first?.endsWith('referente ao pagamento de taxa de condomínio de março.')).toBe(true);
  });

  it.each([
    ['ponto', 'aluguel de dezembro.', 'aluguel de dezembro.'],
    ['exclamação', 'aluguel de dezembro!', 'aluguel de dezembro!'],
    ['interrogação', 'aluguel de dezembro?', 'aluguel de dezembro?'],
    ['reticências', 'aluguel de dezembro...', 'aluguel de dezembro...'],
    ['sem pontuação', 'aluguel de dezembro', 'aluguel de dezembro.'],
    ['aspas depois do ponto', 'serviço "limpeza geral."', 'serviço "limpeza geral."'],
  ])('descrição terminada em %s não duplica a pontuação', (_, description, ending) => {
    const [first] = reciboParagraphs(parsed({ description }));
    expect(first?.endsWith(`referente ao pagamento de ${ending}`)).toBe(true);
  });

  it('valor de 1 centavo fica "R$ 0,01 (um centavo)"', () => {
    const [first] = reciboParagraphs(parsed({ amount: 1 }));
    expect(first).toContain('a importância de R$ 0,01 (um centavo),');
  });

  it('valor máximo fica "R$ 10.000.000,00 (dez milhões de reais)"', () => {
    const [first] = reciboParagraphs(parsed({ amount: 1_000_000_000 }));
    expect(first).toContain('a importância de R$ 10.000.000,00 (dez milhões de reais),');
  });

  it.each(PAYMENT_METHODS)('forma de pagamento "$value" sai com o rótulo "$label"', (m) => {
    expect(reciboParagraphs(parsed({ paymentMethod: m.value }))[1]).toBe(
      `Forma de pagamento: ${m.label}.`,
    );
  });
});

describe('recibo: PDF', () => {
  it('gera um PDF válido de uma página', async () => {
    const bytes = await recibo.generate(validInput(), { watermark: false, createdAt: CREATED_AT });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('título dos metadados é o nome do documento, nunca o nome da pessoa', async () => {
    const bytes = await recibo.generate(validInput(), { watermark: false, createdAt: CREATED_AT });
    const { doc } = await readPdf(bytes);
    expect(doc.getTitle()).toBe('Recibo de pagamento');
    const metadata = [doc.getTitle(), doc.getAuthor(), doc.getSubject(), doc.getKeywords()].join(
      '|',
    );
    expect(metadata).not.toContain('Fulano');
    expect(metadata).not.toContain('Beltrana');
  });

  it('grava a data de criação vinda de quem chama (createdAt)', async () => {
    const bytes = await recibo.generate(validInput(), { watermark: false, createdAt: CREATED_AT });
    const { doc } = await readPdf(bytes);
    expect(doc.getCreationDate()?.toISOString()).toBe(CREATED_AT.toISOString());
  });

  it('o texto desenhado contém o título, o valor, todos os parágrafos e a assinatura', async () => {
    const bytes = await recibo.generate(validInput(), { watermark: false, createdAt: CREATED_AT });
    const text = allText((await readPdf(bytes)).pages);
    expect(text).toContain('RECIBO');
    expect(text).toContain('R$ 1.500,00');
    for (const paragraph of reciboParagraphs(parsed())) expect(text).toContain(paragraph);
    expect(text).toContain('Beltrana Exemplo da Silva');
    expect(text).toContain('CPF 111.444.777-35');
  });

  it('acentos e caracteres especiais saem corretos no PDF', async () => {
    const special = 'Ação Çé Ñandú Œuvre São João (dez) \\ [1] % # $ / “aspas” – • º ª §';
    const bytes = await recibo.generate(
      validInput({ payerName: 'Zé da Conceição', description: special }),
      {
        watermark: false,
        createdAt: CREATED_AT,
      },
    );
    const text = allText((await readPdf(bytes)).pages);
    expect(text).toContain('Zé da Conceição');
    expect(text).toContain(special);
  });

  it('texto que parece comando de PDF não quebra o layout (sai literal, 1 página)', async () => {
    const description = ') Tj ET BT /F1 99 Tf (x) Tj \\( endstream %%EOF';
    const bytes = await recibo.generate(validInput({ description }), {
      watermark: false,
      createdAt: CREATED_AT,
    });
    const { pages } = await readPdf(bytes);
    expect(pages).toHaveLength(1);
    expect(allText(pages)).toContain(description);
  });

  it("prévia tem marca d'água", async () => {
    const bytes = await recibo.generate(validInput(), { watermark: true, createdAt: CREATED_AT });
    const { pages } = await readPdf(bytes);
    expect(watermarks(pages[0]!).length).toBeGreaterThan(0);
  });

  it("PDF final não tem marca d'água", async () => {
    const bytes = await recibo.generate(validInput(), { watermark: false, createdAt: CREATED_AT });
    const { pages } = await readPdf(bytes);
    expect(watermarks(pages[0]!)).toEqual([]);
  });

  it('a mesma entrada com o mesmo createdAt gera bytes idênticos', async () => {
    const options = { watermark: false, createdAt: CREATED_AT };
    const first = await recibo.generate(validInput(), options);
    const second = await recibo.generate(validInput(), options);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  it('entrada inválida lança ZodError e nem começa a desenhar o PDF', async () => {
    const create = vi.spyOn(PdfBuilder, 'create');
    await expect(
      recibo.generate(validInput({ receiverDocument: '529.982.247-24' }), {
        watermark: false,
        createdAt: CREATED_AT,
      }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('recibo: pior entrada', () => {
  /** "W" é a letra mais larga da Times: palavras sem espaço forçam a quebra por caractere. */
  const noSpaces = (n: number) => 'W'.repeat(n);
  /** Palavras longas com acento e espaço (quebra por palavra, linhas mais cheias). */
  const words = (n: number) =>
    'WÇÃÉMWÇÃÉM '
      .repeat(Math.ceil(n / 11))
      .slice(0, n)
      .trim();

  const halfLine = (n: number) =>
    `${'W'.repeat(24)} `
      .repeat(Math.ceil(n / 25))
      .slice(0, n)
      .trim();

  /**
   * Maior valor por extenso dentro do teto do campo (R$ 10.000.000,00):
   * "nove milhões, quatrocentos e setenta e sete mil quatrocentos e setenta e sete
   * reais e setenta e sete centavos".
   */
  const LONGEST_AMOUNT = 9_477_477_77;

  it.each([
    ['palavras gigantes sem espaço', noSpaces],
    ['palavras longas com acento e espaço', words],
    // Pior caso da quebra: palavras pouco maiores que meia linha (uma palavra por linha).
    ['palavras de meia linha', halfLine],
  ])('todos os campos no limite (%s) cabem em uma página', async (_, fill) => {
    const input = validInput({
      payerName: fill(120),
      payerDocument: CNPJ_ALPHANUMERIC,
      receiverName: fill(120),
      receiverDocument: CNPJ_ALPHANUMERIC,
      amount: LONGEST_AMOUNT,
      description: fill(300),
      paymentMethod: 'transferencia',
      city: fill(60),
      date: '2026-09-28',
    });

    const bytes = await recibo.generate(input, { watermark: true, createdAt: CREATED_AT });
    const { pages } = await readPdf(bytes);

    expect(pages.length).toBe(1);
  });
});

describe('recibo: registro', () => {
  it('templates.latest("recibo") devolve a versão 1 com preço de R$ 9,90', () => {
    const template = templates.latest('recibo');
    expect(template?.meta).toMatchObject({ id: 'recibo', version: 1, priceCents: 990 });
  });

  it('templates.get("recibo", 1) devolve o mesmo template (pedido usa a versão gravada)', () => {
    expect(templates.get('recibo', 1)).toBe(recibo);
  });

  it('o recibo aparece na lista de documentos', () => {
    expect(templates.list()).toContain(recibo);
  });
});
