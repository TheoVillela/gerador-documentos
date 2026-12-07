import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { ZodError } from 'zod';
import {
  LEGAL_NOTICE,
  LOCKED_TEXT,
  MAX_PAGES,
  PREVIEW_FOOTER,
  PdfBuilder,
  WATERMARK_TEXT,
} from '../../../src/domain/pdf';
import { templates } from '../../../src/templates';
import { recibo } from '../../../src/templates/recibo';
import { reciboParagraphs, type ReciboData } from '../../../src/templates/recibo/render';
import { PAYMENT_METHODS } from '../../../src/templates/recibo/schema';
import {
  bodyTexts,
  encodingsOf,
  everythingInPdf,
  readPdf,
  type PageContent,
} from '../helpers/pdf-reader';
import { PDF_TEST_TIMEOUT_MS } from '../helpers/timeouts';
import { DOCUMENT_PRICE_CENTS } from '../../../src/domain/pricing';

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

describe('recibo: PDF', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  it('gera um PDF válido de uma página', async () => {
    const bytes = await recibo.generate(validInput(), { preview: false, createdAt: CREATED_AT });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('título dos metadados é o nome do documento, nunca o nome da pessoa', async () => {
    const bytes = await recibo.generate(validInput(), { preview: false, createdAt: CREATED_AT });
    const { doc } = await readPdf(bytes);
    expect(doc.getTitle()).toBe('Recibo de pagamento');
    const metadata = [doc.getTitle(), doc.getAuthor(), doc.getSubject(), doc.getKeywords()].join(
      '|',
    );
    expect(metadata).not.toContain('Fulano');
    expect(metadata).not.toContain('Beltrana');
  });

  it('grava a data de criação vinda de quem chama (createdAt)', async () => {
    const bytes = await recibo.generate(validInput(), { preview: false, createdAt: CREATED_AT });
    const { doc } = await readPdf(bytes);
    expect(doc.getCreationDate()?.toISOString()).toBe(CREATED_AT.toISOString());
  });

  it('o texto desenhado contém o título, o valor, todos os parágrafos e a assinatura', async () => {
    const bytes = await recibo.generate(validInput(), { preview: false, createdAt: CREATED_AT });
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
        preview: false,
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
      preview: false,
      createdAt: CREATED_AT,
    });
    const { pages } = await readPdf(bytes);
    expect(pages).toHaveLength(1);
    expect(allText(pages)).toContain(description);
  });

  it("prévia tem marca d'água", async () => {
    const bytes = await recibo.generate(validInput(), { preview: true, createdAt: CREATED_AT });
    const { pages } = await readPdf(bytes);
    expect(watermarks(pages[0]!).length).toBeGreaterThan(0);
  });

  it('prévia não contém a quitação nem a assinatura (nome e documento de quem recebe)', async () => {
    const bytes = await recibo.generate(validInput(), { preview: true, createdAt: CREATED_AT });
    const text = allText((await readPdf(bytes)).pages);
    expect(text).not.toContain('quitação');
    expect(text).not.toContain('Beltrana Exemplo da Silva');
    expect(text).not.toContain('111.444.777-35');
    expect(text).toContain(LOCKED_TEXT);
    // O resto do texto continua visível na prévia.
    expect(text).toContain(reciboParagraphs(parsed())[0]);
  });

  it("PDF final não tem marca d'água", async () => {
    const bytes = await recibo.generate(validInput(), { preview: false, createdAt: CREATED_AT });
    const { pages } = await readPdf(bytes);
    expect(watermarks(pages[0]!)).toEqual([]);
  });

  it('a mesma entrada com o mesmo createdAt gera bytes idênticos', async () => {
    const options = { preview: false, createdAt: CREATED_AT };
    const first = await recibo.generate(validInput(), options);
    const second = await recibo.generate(validInput(), options);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  it('entrada inválida lança ZodError e nem começa a desenhar o PDF', async () => {
    const create = vi.spyOn(PdfBuilder, 'create');
    await expect(
      recibo.generate(validInput({ receiverDocument: '529.982.247-24' }), {
        preview: false,
        createdAt: CREATED_AT,
      }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('recibo: pior entrada', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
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

    const bytes = await recibo.generate(input, { preview: true, createdAt: CREATED_AT });
    const { pages } = await readPdf(bytes);

    expect(pages.length).toBe(1);
  });
});

describe('recibo: registro', () => {
  it('templates.latest("recibo") devolve a versão 1 com o preço único', () => {
    const template = templates.latest('recibo');
    expect(template?.meta).toMatchObject({
      id: 'recibo',
      version: 1,
      priceCents: DOCUMENT_PRICE_CENTS,
    });
  });

  it('templates.get("recibo", 1) devolve o mesmo template (pedido usa a versão gravada)', () => {
    expect(templates.get('recibo', 1)).toBe(recibo);
  });

  it('o recibo aparece na lista de documentos', () => {
    expect(templates.list()).toContain(recibo);
  });
});

describe(
  'recibo: prévia esconde o que dá valor ao recibo',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /*
     * Marcadores ASCII de uma palavra (a quebra de linha não os parte). CPF fictício
     * com dígito válido, diferente do de quem paga (que aparece na prévia de propósito).
     */
    const RECEIVER_NAME = 'Zzqrecebedor Marcador Inventado';
    const RECEIVER_CPF_MASK = '390.533.447-05';
    const HIDDEN = ['Zzqrecebedor', RECEIVER_CPF_MASK, '39053344705', 'clareza', 'firmo'];
    const input = (overrides: Record<string, unknown> = {}) =>
      validInput({
        receiverName: RECEIVER_NAME,
        receiverDocument: RECEIVER_CPF_MASK,
        ...overrides,
      });

    async function hiddenFoundIn(bytes: Uint8Array, markers: string[]): Promise<string[]> {
      const dump = await everythingInPdf(bytes);
      return markers.filter((m) => encodingsOf(m).some((e) => dump.includes(e)));
    }

    it('o nome, o CPF de quem recebe e a quitação não estão em nenhum lugar do arquivo da prévia', async () => {
      const bytes = await recibo.generate(input(), { preview: true, createdAt: CREATED_AT });

      expect(await hiddenFoundIn(bytes, HIDDEN)).toEqual([]);
    });

    it('controle da busca: no PDF final, os mesmos marcadores são encontrados', async () => {
      const bytes = await recibo.generate(input(), { preview: false, createdAt: CREATED_AT });

      // O CPF sai formatado no final; a forma só com dígitos nunca é desenhada.
      expect(await hiddenFoundIn(bytes, HIDDEN)).toEqual(HIDDEN.filter((m) => m !== '39053344705'));
    });

    it('com CNPJ de quem recebe, o CNPJ e o "firmamos" também não estão na prévia', async () => {
      const markers = ['Zzqrecebedor', '12.ABC.345/01DE-35', '12ABC34501DE35', 'firmamos'];
      const data = input({ receiverDocument: CNPJ_ALPHANUMERIC });

      const preview = await recibo.generate(data, { preview: true, createdAt: CREATED_AT });
      const final = await recibo.generate(data, { preview: false, createdAt: CREATED_AT });

      expect(await hiddenFoundIn(preview, markers)).toEqual([]);
      // CNPJ sai formatado no final; a forma só com dígitos não é desenhada.
      expect(await hiddenFoundIn(final, markers)).toEqual([
        'Zzqrecebedor',
        '12.ABC.345/01DE-35',
        'firmamos',
      ]);
    });

    it('a prévia é idêntica byte a byte para qualquer nome e CPF de quem recebe (não revela nem o tamanho)', async () => {
      const receivers = [
        { receiverName: 'A', receiverDocument: CPF_RECEIVER },
        { receiverName: 'W'.repeat(120), receiverDocument: '390.533.447-05' },
        { receiverName: 'Zé da Conceição Ñandú', receiverDocument: '529.982.247-25' },
        { receiverName: `${'Wide '.repeat(23)}W`, receiverDocument: '111.444.777-35' },
      ];
      const hashes = new Set<string>();
      for (const receiver of receivers) {
        const bytes = await recibo.generate(validInput(receiver), {
          preview: true,
          createdAt: CREATED_AT,
        });
        hashes.add(createHash('sha256').update(bytes).digest('hex'));
      }

      expect(hashes.size).toBe(1);
    });

    it('a prévia tem duas caixas de trecho bloqueado (quitação e assinatura), sem linha de assinatura', async () => {
      const { pages } = await readPdf(
        await recibo.generate(input(), { preview: true, createdAt: CREATED_AT }),
      );

      expect(pages.flatMap((p) => p.rects)).toHaveLength(2);
      expect(allText(pages).split(LOCKED_TEXT)).toHaveLength(3);
      // Os segmentos que sobram são as bordas das caixas (largura total), nunca a linha de 60%.
      const signatureLines = pages
        .flatMap((p) => p.lines)
        .filter((l) => l.y1 === l.y2 && l.x1 > 100);
      expect(signatureLines).toEqual([]);
    });

    it('a prévia mostra o resto do texto: valor, primeiro parágrafo, forma de pagamento e cidade/data', async () => {
      const text = allText(
        (await readPdf(await recibo.generate(input(), { preview: true, createdAt: CREATED_AT })))
          .pages,
      );
      const [first, payment, , cityDate] = reciboParagraphs(parsed());

      expect(text).toContain('RECIBO');
      expect(text).toContain('R$ 1.500,00');
      expect(text).toContain(first);
      expect(text).toContain(payment);
      expect(text).toContain(cityDate);
    });

    it("a prévia tem marca d'água e rodapé de prévia em todas as páginas", async () => {
      const { pages } = await readPdf(
        await recibo.generate(input(), { preview: true, createdAt: CREATED_AT }),
      );

      for (const page of pages) {
        expect(watermarks(page).length).toBeGreaterThan(0);
        expect(bodyTexts(page).map((t) => t.text)).toContain(`${PREVIEW_FOOTER} ${LEGAL_NOTICE}`);
      }
    });

    it("o PDF final não tem marca d'água, rodapé de prévia, caixa nem o texto da caixa", async () => {
      const bytes = await recibo.generate(input(), { preview: false, createdAt: CREATED_AT });
      const { pages } = await readPdf(bytes);

      for (const page of pages) {
        expect(page.texts.filter((t) => t.rotated)).toEqual([]);
        expect(page.rects).toEqual([]);
        for (const t of bodyTexts(page)) {
          expect(t.text).not.toContain('PRÉVIA');
          expect(t.text).not.toContain(LOCKED_TEXT);
        }
      }
      const lockedHex = Buffer.from(LOCKED_TEXT, 'latin1').toString('hex');
      expect(await everythingInPdf(bytes)).not.toContain(lockedHex);
    });
  },
);

describe('recibo: pior entrada, prévia e final', { timeout: PDF_TEST_TIMEOUT_MS }, () => {
  const longWords = (n: number) =>
    'WÇÃÉMWÇÃÉM '
      .repeat(Math.ceil(n / 11))
      .slice(0, n)
      .trim();

  it.each([
    ['prévia', true],
    ['final', false],
  ])(
    '%s com nome de quem recebe no limite e descrição longa cabe no teto de páginas',
    async (_, preview) => {
      const data = validInput({
        payerName: 'W'.repeat(120),
        receiverName: longWords(120),
        receiverDocument: CNPJ_ALPHANUMERIC,
        amount: 9_477_477_77,
        description: longWords(300),
        city: 'W'.repeat(60),
      });

      const { pages } = await readPdf(
        await recibo.generate(data, { preview, createdAt: CREATED_AT }),
      );

      expect(pages.length).toBeLessThanOrEqual(MAX_PAGES);
      expect(pages.length).toBe(1);
    },
  );
});

describe(
  'recibo v1: PDF final congelado (caracterização)',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    /*
     * O pedido guarda `template_version`: quem comprou a v1 recebe sempre o mesmo
     * documento. O `template_version` versiona texto e layout, não a serialização:
     * - Se só o hash quebrar e o snapshot estrutural ao lado continuar verde (ex.:
     *   atualização do pdf-lib), confira o PDF visualmente e atualize o hash.
     * - Se o snapshot estrutural quebrar, o texto ou o layout da v1 mudou: suba
     *   `meta.version` em vez de atualizar o esperado.
     * Os valores foram conferidos contra a `main` antes da #9 (mesmos bytes do PDF de
     * antes da prévia bloqueada).
     */
    const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

    it('texto, posição e fonte de cada linha do recibo de referência', async () => {
      const bytes = await recibo.generate(validInput(), { preview: false, createdAt: CREATED_AT });
      const { pages } = await readPdf(bytes);

      const snapshot = pages.map((p) => ({
        texts: bodyTexts(p).map((t) => [t.text, +t.x.toFixed(2), +t.y.toFixed(2), t.font, t.size]),
        lines: p.lines.map((l) => [l.x1, l.y1, l.x2, l.y2].map((n) => +n.toFixed(2))),
      }));
      expect(snapshot).toEqual([
        {
          texts: [
            ['RECIBO', 266.08, 761.99, 'Times-Bold', 16],
            ['Valor: ', 56.7, 735.04, 'Times-Bold', 11],
            ['R$ 1.500,00', 88.98, 735.04, 'Times-Roman', 11],
            [
              'Recebi de Fulano de Tal Exemplo, CPF 529.982.247-25, a importância de R$ 1.500,00 (mil e quinhentos',
              56.7,
              704.42,
              'Times-Roman',
              11,
            ],
            [
              'reais), referente ao pagamento de aluguel de dezembro de 2026 do imóvel da Rua das Flores, 123.',
              56.7,
              688.47,
              'Times-Roman',
              11,
            ],
            ['Forma de pagamento: Pix.', 56.7, 667.02, 'Times-Roman', 11],
            [
              'Para maior clareza, firmo o presente recibo, dando plena quitação do valor acima.',
              56.7,
              645.57,
              'Times-Roman',
              11,
            ],
            ['São Paulo, 3 de dezembro de 2026.', 56.7, 624.12, 'Times-Roman', 11],
            ['Beltrana Exemplo da Silva', 238.74, 570.77, 'Times-Roman', 11],
            ['CPF 111.444.777-35', 251.65, 554.82, 'Times-Roman', 11],
            [
              'Modelo de documento. Não substitui orientação jurídica.',
              56.7,
              28.35,
              'Times-Roman',
              8,
            ],
            ['Página 1 de 1', 495.37, 28.35, 'Times-Roman', 8],
          ],
          lines: [[153.08, 586.72, 442.2, 586.72]],
        },
      ]);
    });

    it.each([
      [
        'recibo de referência',
        () => validInput(),
        'df6d9c60eb97830f90b40690f47ee540437d736b8c23c58c1655b59c4a544dc6',
      ],
      [
        'pior entrada (campos no limite, CNPJ alfanumérico)',
        () =>
          validInput({
            payerName: 'W'.repeat(120),
            payerDocument: '',
            receiverName: 'WÇÃÉMWÇÃÉM '.repeat(11).slice(0, 120).trim(),
            receiverDocument: CNPJ_ALPHANUMERIC,
            amount: 947_747_777,
            description: 'W'.repeat(300),
            city: 'X'.repeat(60),
          }),
        '0ab7d7cc0e36843cf6ae2b17f7e08fe053a11221836fd13e6823ddc1f87ebe3a',
      ],
    ])('bytes idênticos aos da v1 congelada: %s', async (_, data, expected) => {
      const bytes = await recibo.generate(data(), { preview: false, createdAt: CREATED_AT });

      expect(sha256(bytes)).toBe(expected);
    });
  },
);
