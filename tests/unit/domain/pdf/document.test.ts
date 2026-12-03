import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import {
  LAYOUT,
  LEGAL_NOTICE,
  LOCKED_TEXT,
  MAX_PAGES,
  PAGE_HEIGHT,
  PAGE_WIDTH,
  PREVIEW_FOOTER,
  PdfBuilder,
  PdfTooLongError,
  WATERMARK_TEXT,
} from '../../../../src/domain/pdf';
import {
  bodyTexts,
  encodingsOf,
  everythingInPdf,
  readPdf,
  widthOf,
  type PageContent,
} from '../../helpers/pdf-reader';

const MARGIN = LAYOUT.margin;
const TOLERANCE = 0.01;
/** Data fixa (sem relógio real); segundos inteiros, que é a precisão da data no PDF. */
const CREATED_AT = new Date('2026-03-15T12:34:56Z');

/** Dados fictícios (CPF com dígito verificador válido, mas inventado). */
const NAME = 'Fulana de Tal Exemplo';
const CPF = 'CPF 123.456.789-09';

const LOREM =
  'O locatário obriga-se a pagar pontualmente o aluguel e os encargos da locação, ' +
  'a conservar o imóvel e a restituí-lo, finda a locação, no estado em que o recebeu.';

async function build(
  fill: (b: PdfBuilder) => void,
  options: { title?: string; preview?: boolean; createdAt?: Date } = {},
): Promise<Uint8Array> {
  const builder = await PdfBuilder.create({
    title: options.title ?? 'Recibo',
    preview: options.preview ?? false,
    createdAt: options.createdAt ?? CREATED_AT,
  });
  fill(builder);
  return builder.finish();
}

const textsOf = (page: PageContent) => bodyTexts(page).map((t) => t.text);
/** Texto do corpo (sem marca d'água e sem rodapé, que fica abaixo de LAYOUT.bottom). */
const contentOf = (page: PageContent) =>
  bodyTexts(page).filter((t) => t.y >= LAYOUT.bottom - TOLERANCE);
/** A página tem conteúdo de verdade (texto do corpo ou linha de assinatura). */
const hasContent = (page: PageContent) => contentOf(page).length > 0 || page.lines.length > 0;

describe('PdfBuilder: arquivo gerado', () => {
  it('gera bytes que começam com o cabeçalho %PDF-', async () => {
    const bytes = await build((b) => b.heading('Recibo'));
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-');
  });

  it('gera um PDF que a pdf-lib consegue abrir de novo', async () => {
    const bytes = await build((b) => b.heading('Recibo').paragraph(LOREM));
    await expect(PDFDocument.load(bytes)).resolves.toBeInstanceOf(PDFDocument);
  });

  it('gera páginas A4', async () => {
    const { doc } = await readPdf(await build((b) => b.paragraph(LOREM)));
    const { width, height } = doc.getPage(0).getSize();
    expect(width).toBeCloseTo(PAGE_WIDTH, 2);
    expect(height).toBeCloseTo(PAGE_HEIGHT, 2);
  });

  it('grava o título nos metadados, com acentos', async () => {
    const { doc } = await readPdf(
      await build((b) => b.paragraph('x'), { title: 'Declaração de residência' }),
    );
    expect(doc.getTitle()).toBe('Declaração de residência');
  });

  it('grava o produtor e o criador nos metadados', async () => {
    const { doc } = await readPdf(await build((b) => b.paragraph('x')));
    expect(doc.getProducer()).toBe('gerador-documentos');
    expect(doc.getCreator()).toBe('gerador-documentos');
  });

  it('documento curto cabe em uma página', async () => {
    const { pages } = await readPdf(await build((b) => b.heading('Recibo').paragraph(LOREM)));
    expect(pages).toHaveLength(1);
  });

  it('documento sem conteúdo ainda tem uma página com rodapé', async () => {
    const { pages } = await readPdf(await build(() => {}));
    expect(pages).toHaveLength(1);
    expect(textsOf(pages[0]!)).toContain(LEGAL_NOTICE);
  });
});

describe('PdfBuilder: texto no PDF', () => {
  it('escreve título, subtítulo, parágrafo e campo na ordem', async () => {
    const { pages } = await readPdf(
      await build((b) =>
        b.heading('Recibo').subheading('Partes').paragraph('Texto curto.').field('Nome', NAME),
      ),
    );
    expect(textsOf(pages[0]!).slice(0, 5)).toEqual([
      'Recibo',
      'Partes',
      'Texto curto.',
      'Nome: ',
      NAME,
    ]);
  });

  it('desenha o texto de cima para baixo (y decrescente)', async () => {
    const { pages } = await readPdf(
      await build((b) => b.heading('A').paragraph('B').paragraph('C').field('D', 'E')),
    );
    const ys = bodyTexts(pages[0]!)
      .filter((t) => ['A', 'B', 'C', 'D: '].includes(t.text))
      .map((t) => t.y);
    expect(ys).toEqual([...ys].sort((a, b) => b - a));
  });

  it('usa negrito no título e no rótulo do campo e fonte normal no valor', async () => {
    const { pages } = await readPdf(await build((b) => b.heading('Recibo').field('Nome', NAME)));
    const byText = new Map(bodyTexts(pages[0]!).map((t) => [t.text, t.font]));
    expect(byText.get('Recibo')).toBe('Times-Bold');
    expect(byText.get('Nome: ')).toBe('Times-Bold');
    expect(byText.get(NAME)).toBe('Times-Roman');
  });

  it('centraliza o título na página', async () => {
    const { pages } = await readPdf(await build((b) => b.heading('Contrato de aluguel')));
    const title = bodyTexts(pages[0]!).find((t) => t.text === 'Contrato de aluguel')!;
    const width = await widthOf(title.text, title.font, title.size);
    expect(title.x + width / 2).toBeCloseTo(PAGE_WIDTH / 2, 1);
  });

  it('escreve acentos, cedilha e tipografia brasileira sem trocar caracteres', async () => {
    const text = 'Ação São João nº 12, 1º/2ª via, 30° § 1º “aspas” ‘simples’ – — • R$ 1.234,56';
    const { pages } = await readPdf(await build((b) => b.paragraph(text)));
    expect(textsOf(pages[0]!)).toContain(text);
  });

  it('escreve as letras do Latin Extended-A aceitas pelo validador (Œ œ Š š Ÿ Ž ž)', async () => {
    const text = 'Œuvre œil Šimon šal Ÿves Žana žito ÿ';
    const { pages } = await readPdf(await build((b) => b.paragraph(text)));
    expect(textsOf(pages[0]!)).toContain(text);
  });

  it('grava o texto acentuado em WinAnsi no content stream (busca pelos bytes)', async () => {
    const doc = await PDFDocument.create();
    const times = await doc.embedFont(StandardFonts.TimesRoman);
    const expected = times.encodeText('Declaração de residência').toString(); // '<...>'
    const { pages } = await readPdf(await build((b) => b.paragraph('Declaração de residência')));
    expect(pages[0]!.raw).toContain(`${expected} Tj`);
  });

  it('texto com sintaxe de PDF é desenhado como texto, sem virar comando', async () => {
    const evil = ') Tj ET BT /F1 99 Tf 0 0 Td (INJETADO) Tj ET BT (';
    const { pages } = await readPdf(await build((b) => b.paragraph(evil)));
    expect(textsOf(pages[0]!)).toContain(evil);
    expect(pages[0]!.raw).not.toContain('/F1 99 Tf');
    expect(pages[0]!.raw).not.toContain('(INJETADO)');
  });

  it('texto com barras invertidas e parênteses desbalanceados sai igual', async () => {
    const text = 'C:\\pasta\\arquivo (((( ]]]] \\\\ \\( \\)';
    const { pages } = await readPdf(await build((b) => b.paragraph(text)));
    expect(textsOf(pages[0]!)).toContain(text);
  });

  it('quebra de linha do texto vira linha nova no PDF', async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph('linha 1\nlinha 2')));
    const [l1, l2] = bodyTexts(pages[0]!).filter((t) => t.text.startsWith('linha'));
    expect(l1!.text).toBe('linha 1');
    expect(l2!.text).toBe('linha 2');
    expect(l2!.y).toBeLessThan(l1!.y);
  });

  it('parágrafo vazio não desenha nada e não quebra a geração', async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph('')));
    expect(textsOf(pages[0]!)).toEqual([LEGAL_NOTICE, 'Página 1 de 1']);
  });

  it('valor longo do campo quebra linha alinhado depois do rótulo', async () => {
    const { pages } = await readPdf(await build((b) => b.field('Endereço', LOREM + ' ' + LOREM)));
    const texts = bodyTexts(pages[0]!);
    const label = texts.find((t) => t.text === 'Endereço: ')!;
    const values = texts.filter((t) => t.font === 'Times-Roman' && t.size === 11);
    expect(values.length).toBeGreaterThan(1);
    const labelWidth = await widthOf(label.text, label.font, label.size);
    for (const v of values) expect(v.x).toBeCloseTo(label.x + labelWidth, 2);
  });

  it('rótulo de campo mais largo que a página dá erro em vez de travar', async () => {
    const builder = await PdfBuilder.create({
      title: 'x',
      preview: false,
      createdAt: CREATED_AT,
    });
    expect(() => builder.field('Rótulo'.repeat(40), 'valor')).toThrow(RangeError);
  });
});

describe('PdfBuilder: limites da página', () => {
  it('palavra gigante sem espaço não dá erro e não sai da página', async () => {
    const giant = 'A'.repeat(2000);
    const { pages } = await readPdf(await build((b) => b.heading(giant).paragraph(giant)));
    for (const page of pages) {
      for (const t of bodyTexts(page)) {
        const width = await widthOf(t.text, t.font, t.size);
        expect(t.x).toBeGreaterThanOrEqual(MARGIN - TOLERANCE);
        expect(t.x + width).toBeLessThanOrEqual(PAGE_WIDTH - MARGIN + TOLERANCE);
      }
    }
  });

  it('palavra gigante no valor de um campo não sai da página', async () => {
    const { pages } = await readPdf(await build((b) => b.field('CPF', '9'.repeat(500))));
    for (const t of bodyTexts(pages[0]!)) {
      const width = await widthOf(t.text, t.font, t.size);
      expect(t.x + width).toBeLessThanOrEqual(PAGE_WIDTH - MARGIN + TOLERANCE);
    }
  });

  it('palavra gigante não perde caracteres', async () => {
    const giant = 'B'.repeat(2000);
    const { pages } = await readPdf(await build((b) => b.paragraph(giant)));
    const drawn = pages
      .flatMap((p) => bodyTexts(p))
      .filter((t) => /^B+$/.test(t.text))
      .map((t) => t.text)
      .join('');
    expect(drawn).toBe(giant);
  });

  it('conteúdo nunca invade o rodapé nem passa do topo', async () => {
    const { pages } = await readPdf(
      await build((b) => {
        for (let i = 0; i < 80; i++) b.heading('Título').field('Nome', NAME).paragraph(LOREM);
      }),
    );
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      const content = bodyTexts(page).filter((t) => t.size !== 8);
      for (const t of content) {
        expect(t.y).toBeGreaterThanOrEqual(LAYOUT.bottom - TOLERANCE);
        expect(t.y + t.size).toBeLessThanOrEqual(LAYOUT.top + TOLERANCE);
      }
    }
  });

  it('só o rodapé fica abaixo da área útil', async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph(LOREM)));
    const below = bodyTexts(pages[0]!).filter((t) => t.y < LAYOUT.bottom);
    expect(below.map((t) => [t.text, t.y])).toEqual([
      [LEGAL_NOTICE, LAYOUT.footerY],
      ['Página 1 de 1', LAYOUT.footerY],
    ]);
  });
});

describe('PdfBuilder: várias páginas e rodapé', () => {
  async function longDocument(preview = false) {
    return readPdf(
      await build(
        (b) => {
          b.heading('Contrato de prestação de serviços');
          for (let i = 1; i <= 60; i++) b.subheading(`Cláusula ${i}ª`).paragraph(LOREM);
        },
        { preview },
      ),
    );
  }

  it('documento longo quebra em mais de uma página', async () => {
    const { pages } = await longDocument();
    expect(pages.length).toBeGreaterThan(1);
  });

  it('numera cada página como "Página X de N"', async () => {
    const { pages } = await longDocument();
    pages.forEach((page, i) => {
      expect(textsOf(page)).toContain(`Página ${i + 1} de ${pages.length}`);
    });
  });

  it('documento curto mostra "Página 1 de 1"', async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph('x')));
    expect(textsOf(pages[0]!)).toContain('Página 1 de 1');
  });

  it('põe o aviso jurídico em todas as páginas', async () => {
    const { pages } = await longDocument();
    for (const page of pages) expect(textsOf(page)).toContain(LEGAL_NOTICE);
  });

  it('não perde nem repete cláusulas na quebra de página', async () => {
    const { pages } = await longDocument();
    const headings = pages.flatMap((p) => textsOf(p)).filter((t) => t.startsWith('Cláusula '));
    expect(headings).toEqual(Array.from({ length: 60 }, (_, i) => `Cláusula ${i + 1}ª`));
  });

  it('não gera página só com rodapé no fim', async () => {
    const { pages } = await longDocument();
    expect(hasContent(pages.at(-1)!)).toBe(true);
  });
});

describe("PdfBuilder: marca d'água", () => {
  const watermarkTexts = (page: PageContent) => page.texts.filter((t) => t.text === WATERMARK_TEXT);

  it("a prévia tem marca d'água diagonal na página", async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph(LOREM), { preview: true }));
    const marks = watermarkTexts(pages[0]!);
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) expect(m.rotated).toBe(true);
  });

  it("a marca d'água se repete em grade (difícil de recortar)", async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph(LOREM), { preview: true }));
    const marks = watermarkTexts(pages[0]!);
    expect(new Set(marks.map((m) => Math.round(m.y))).size).toBeGreaterThan(3);
    expect(new Set(marks.map((m) => Math.round(m.x))).size).toBeGreaterThan(2);
  });

  it("a prévia tem marca d'água em todas as páginas", async () => {
    const bytes = await build(
      (b) => {
        for (let i = 0; i < 60; i++) b.paragraph(LOREM);
      },
      { preview: true },
    );
    const { pages } = await readPdf(bytes);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(watermarkTexts(page).length).toBeGreaterThan(0);
  });

  it("o PDF final não tem marca d'água", async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph(LOREM), { preview: false }));
    expect(watermarkTexts(pages[0]!)).toEqual([]);
    expect(pages[0]!.texts.filter((t) => t.rotated)).toEqual([]);
  });

  it("o PDF final não tem os bytes da marca d'água em nenhum content stream", async () => {
    const doc = await PDFDocument.create();
    const bold: PDFFont = await doc.embedFont(StandardFonts.TimesRomanBold);
    const encoded = bold.encodeText(WATERMARK_TEXT).toString();
    const { pages } = await readPdf(
      await build(
        (b) => {
          for (let i = 0; i < 60; i++) b.paragraph(LOREM);
        },
        { preview: false },
      ),
    );
    for (const page of pages) expect(page.raw).not.toContain(encoded);
  });

  it("prévia e final têm o mesmo conteúdo, só muda a marca d'água e o rodapé", async () => {
    const fill = (b: PdfBuilder) => b.heading('Recibo').field('Nome', NAME).paragraph(LOREM);
    const preview = await readPdf(await build(fill, { preview: true }));
    const final = await readPdf(await build(fill, { preview: false }));
    const content = (p: PageContent) => contentOf(p).map((t) => t.text);
    expect(content(preview.pages[0]!)).toEqual(content(final.pages[0]!));
  });

  it('o rodapé da prévia avisa que é prévia e mantém o aviso jurídico', async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph(LOREM), { preview: true }));
    expect(textsOf(pages[0]!)).toContain(`${PREVIEW_FOOTER} ${LEGAL_NOTICE}`);
  });

  it('o rodapé do PDF final não fala em prévia', async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph(LOREM), { preview: false }));
    for (const t of textsOf(pages[0]!)) expect(t).not.toContain('PRÉVIA');
  });

  it("a marca d'água usa a mesma fonte do negrito do corpo (não dá para filtrar pela fonte)", async () => {
    const { pages } = await readPdf(await build((b) => b.heading('Recibo'), { preview: true }));
    const fonts = new Set(pages[0]!.texts.filter((t) => t.rotated).map((t) => t.font));
    expect([...fonts]).toEqual(['Times-Bold']);
  });
});

describe('PdfBuilder: assinatura', () => {
  /** Páginas onde aparece cada parte do bloco de assinatura (linha, nome, detalhe). */
  function signaturePages(pages: PageContent[], name: string, detail: string) {
    const pagesWhere = (pred: (p: PageContent) => boolean) =>
      pages.flatMap((p, i) => (pred(p) ? [i] : []));
    return {
      line: pagesWhere((p) => p.lines.length > 0),
      name: pagesWhere((p) => textsOf(p).some((t) => t !== '' && name.includes(t))),
      detail: pagesWhere((p) => textsOf(p).includes(detail)),
    };
  }

  /** Espera que linha, nome e detalhe estejam todos numa mesma e única página. */
  function expectOnSamePage(where: ReturnType<typeof signaturePages>, offset: number) {
    expect(where.line, `offset ${offset}`).toHaveLength(1);
    expect({ offset, name: where.name, detail: where.detail }).toEqual({
      offset,
      name: where.line,
      detail: where.line,
    });
  }

  it('desenha a linha horizontal com o nome e o detalhe centralizados embaixo', async () => {
    const { pages } = await readPdf(await build((b) => b.signature(NAME, CPF)));
    const [line] = pages[0]!.lines;
    const texts = bodyTexts(pages[0]!);
    const name = texts.find((t) => t.text === NAME)!;
    const detail = texts.find((t) => t.text === CPF)!;
    expect(line!.y1).toBe(line!.y2);
    expect(name.y).toBeLessThan(line!.y1);
    expect(detail.y).toBeLessThan(name.y);
    const nameWidth = await widthOf(name.text, name.font, name.size);
    expect(name.x + nameWidth / 2).toBeCloseTo(PAGE_WIDTH / 2, 1);
  });

  it('assinatura sem detalhe desenha só o nome', async () => {
    const { pages } = await readPdf(await build((b) => b.signature(NAME)));
    expect(textsOf(pages[0]!)).toEqual([NAME, LEGAL_NOTICE, 'Página 1 de 1']);
  });

  it('assinatura perto do fim da página vai inteira para a página seguinte', async () => {
    // Espaço que deixa ~40 pt livres acima do rodapé: menos que o bloco de assinatura.
    const { pages } = await readPdf(await build((b) => b.space(650).signature(NAME, CPF)));
    expect(pages).toHaveLength(2);
    expect(signaturePages(pages, NAME, CPF)).toEqual({ line: [1], name: [1], detail: [1] });
  });

  it('a assinatura nunca é partida entre páginas, em qualquer posição', async () => {
    for (let offset = 0; offset <= 700; offset += 4) {
      const { pages } = await readPdf(await build((b) => b.space(offset).signature(NAME, CPF)));
      expectOnSamePage(signaturePages(pages, NAME, CPF), offset);
    }
  });

  it('assinatura com nome longo (duas linhas) também não é partida entre páginas', async () => {
    const longName = 'Fulana Beltrana Ciclana de Tal Exemplo Inventado '.repeat(3).trim();
    for (let offset = 0; offset <= 700; offset += 4) {
      const { pages } = await readPdf(await build((b) => b.space(offset).signature(longName, CPF)));
      expectOnSamePage(signaturePages(pages, longName, CPF), offset);
    }
  });
});

describe('PdfBuilder: metadados e determinismo', () => {
  it('grava a data de criação igual a createdAt', async () => {
    const { doc } = await readPdf(await build((b) => b.paragraph('x')));
    expect(doc.getCreationDate()?.toISOString()).toBe(CREATED_AT.toISOString());
  });

  it('grava a data de modificação igual a createdAt', async () => {
    const { doc } = await readPdf(await build((b) => b.paragraph('x')));
    expect(doc.getModificationDate()?.toISOString()).toBe(CREATED_AT.toISOString());
  });

  it('a mesma entrada com o mesmo createdAt gera bytes idênticos', async () => {
    const fill = (b: PdfBuilder) =>
      b.heading('Recibo').field('Nome', NAME).paragraph(LOREM).signature(NAME, CPF);
    const first = await build(fill, { preview: true });
    const second = await build(fill, { preview: true });
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  it('createdAt diferente gera arquivo diferente (a data entra no PDF)', async () => {
    const fill = (b: PdfBuilder) => b.paragraph('x');
    const a = await build(fill, { createdAt: CREATED_AT });
    const b = await build(fill, { createdAt: new Date('2026-03-16T12:34:56Z') });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it('chamar finish() duas vezes é recusado', async () => {
    const builder = await PdfBuilder.create({
      title: 'Recibo',
      preview: false,
      createdAt: CREATED_AT,
    });
    builder.paragraph('x');
    await builder.finish();
    await expect(builder.finish()).rejects.toThrow();
  });
});

/** Varredura de posições perto do fim da primeira página (a área útil acaba em ~692 pt). */
const OFFSETS = Array.from({ length: (720 - 560) / 2 + 1 }, (_, i) => 560 + i * 2);

describe('PdfBuilder: sem página em branco no fim', () => {
  const lastElements: [string, (b: PdfBuilder) => void][] = [
    ['título', (b) => b.heading('Título final')],
    ['subtítulo', (b) => b.subheading('Seção final')],
    ['parágrafo', (b) => b.paragraph(LOREM)],
    ['campo', (b) => b.field('Nome', NAME)],
    ['assinatura', (b) => b.signature(NAME, CPF)],
    ['parágrafo seguido de espaço grande', (b) => b.paragraph('Fim.').space(300)],
  ];

  // A primeira página começa com conteúdo; o espaço empurra o último elemento para
  // perto do fim da área útil, de 2 em 2 pt, cruzando o ponto de quebra de página.
  it.each(lastElements)(
    '%s como último elemento: toda página tem conteúdo, em qualquer posição',
    async (_, last) => {
      const pageCounts = new Set<number>();
      for (const offset of OFFSETS) {
        const { pages } = await readPdf(
          await build((b) => last(b.paragraph('Início.').space(offset))),
        );
        pageCounts.add(pages.length);
        const empty = pages.flatMap((p, i) => (hasContent(p) ? [] : [i + 1]));
        expect({ offset, emptyPages: empty }).toEqual({ offset, emptyPages: [] });
      }
      expect([...pageCounts].sort(), 'a varredura cruza a quebra de página').toEqual([1, 2]);
    },
  );

  it('espaço no fim do documento não abre página nova', async () => {
    const { pages } = await readPdf(await build((b) => b.paragraph('x').space(5000)));
    expect(pages).toHaveLength(1);
  });
});

describe('PdfBuilder: título não fica órfão no pé da página', () => {
  const FIRST_LINE_START = 'O locatário';
  const titles: [string, string, (b: PdfBuilder, t: string) => void][] = [
    ['título', 'Cláusula de teste', (b, t) => b.heading(t)],
    ['título longo (duas linhas)', 'Contrato de locação '.repeat(6).trim(), (b, t) => b.heading(t)],
    ['subtítulo', 'Cláusula 3ª — Do pagamento', (b, t) => b.subheading(t)],
    ['subtítulo longo (duas linhas)', 'Do pagamento '.repeat(8).trim(), (b, t) => b.subheading(t)],
  ];

  it.each(titles)(
    '%s seguido de parágrafo: o título e a primeira linha ficam na mesma página',
    async (_, title, addTitle) => {
      const pageCounts = new Set<number>();
      for (const offset of OFFSETS) {
        const { pages } = await readPdf(
          await build((b) => {
            b.space(offset);
            addTitle(b, title);
            b.paragraph(LOREM);
          }),
        );
        const pageOf = (pred: (text: string) => boolean) =>
          pages.flatMap((p, i) => (contentOf(p).some((t) => pred(t.text)) ? [i] : []));
        pageCounts.add(pages.length);
        const titlePages = pageOf((t) => title.includes(t));
        const firstLinePage = pageOf((t) => t.startsWith(FIRST_LINE_START));
        expect({ offset, titlePages }).toEqual({ offset, titlePages: firstLinePage });
      }
      expect([...pageCounts].sort(), 'a varredura cruza a quebra de página').toEqual([1, 2]);
    },
  );

  it('título seguido de campo: o título e o campo ficam na mesma página', async () => {
    for (const offset of OFFSETS) {
      const { pages } = await readPdf(
        await build((b) => b.space(offset).heading('Partes').field('Nome', NAME)),
      );
      const page = pages.findIndex((p) => textsOf(p).includes('Partes'));
      expect({ offset, field: textsOf(pages[page]!).includes(NAME) }).toEqual({
        offset,
        field: true,
      });
    }
  });
});

describe('PdfBuilder: teto de páginas (MAX_PAGES)', () => {
  /** Quantas linhas de corpo cabem numa página, medido no próprio PDF (sem copiar constantes). */
  async function linesPerPage(): Promise<number> {
    const { pages } = await readPdf(await build((b) => b.paragraph('x\n'.repeat(200))));
    return contentOf(pages[0]!).filter((t) => t.text === 'x').length;
  }

  it('documento com exatamente MAX_PAGES páginas é gerado', async () => {
    const perPage = await linesPerPage();
    const { pages } = await readPdf(
      await build((b) =>
        b.paragraph(
          Array(perPage * MAX_PAGES)
            .fill('x')
            .join('\n'),
        ),
      ),
    );
    expect(pages).toHaveLength(MAX_PAGES);
  });

  it('uma linha a mais que MAX_PAGES páginas lança PdfTooLongError', async () => {
    const perPage = await linesPerPage();
    const builder = await PdfBuilder.create({
      title: 'Recibo',
      preview: false,
      createdAt: CREATED_AT,
    });
    const text = Array(perPage * MAX_PAGES + 1)
      .fill('x')
      .join('\n');
    expect(() => builder.paragraph(text)).toThrow(PdfTooLongError);
  });

  it('o erro se chama PdfTooLongError e cita o limite', async () => {
    const builder = await PdfBuilder.create({
      title: 'Recibo',
      preview: false,
      createdAt: CREATED_AT,
    });
    try {
      builder.paragraph('\n'.repeat(5000));
      expect.unreachable('deveria ter lançado');
    } catch (error) {
      expect(error).toBeInstanceOf(PdfTooLongError);
      expect((error as Error).name).toBe('PdfTooLongError');
      expect((error as Error).message).toContain(String(MAX_PAGES));
    }
  });

  it('textarea cheio de linhas em branco falha rápido em vez de gerar páginas sem fim', async () => {
    const builder = await PdfBuilder.create({
      title: 'Recibo',
      preview: true,
      createdAt: CREATED_AT,
    });
    expect(() => builder.paragraph('\n'.repeat(100_000))).toThrow(PdfTooLongError);
  });
});

describe('PdfBuilder: trecho bloqueado (locked)', () => {
  const SECRET = 'Zzqtrecho secreto da quitação';
  const fill = (b: PdfBuilder) =>
    b.paragraph(LOREM).locked((p) => p.paragraph(SECRET).signature(NAME, CPF));
  const allTextOf = (pages: PageContent[]) =>
    pages.flatMap((page) => page.texts.map((t) => t.text)).join(' ');

  it('na prévia, o conteúdo bloqueado não entra no PDF e sai a caixa', async () => {
    const { pages } = await readPdf(await build(fill, { preview: true }));
    const text = allTextOf(pages);
    expect(text).not.toContain('Zzqtrecho');
    expect(text).not.toContain(NAME);
    expect(text).not.toContain(CPF);
    expect(text).toContain(LOCKED_TEXT);
    // Nem a linha da assinatura (as linhas que sobram são a borda da caixa, da largura do conteúdo).
    const signatureWidth = LAYOUT.contentWidth * 0.6;
    const widths = pages[0]!.lines.map((l) => Math.abs(l.x2 - l.x1));
    for (const w of widths) expect(Math.abs(w - signatureWidth)).toBeGreaterThan(1);
  });

  it('no PDF final, o conteúdo sai e a caixa não', async () => {
    const { pages } = await readPdf(await build(fill, { preview: false }));
    const text = allTextOf(pages);
    expect(text).toContain(SECRET);
    expect(text).toContain(NAME);
    expect(text).not.toContain(LOCKED_TEXT);
  });

  it('na prévia, a altura da caixa não depende do tamanho do conteúdo escondido', async () => {
    const after = async (hidden: string) => {
      const { pages } = await readPdf(
        await build((b) => b.locked((p) => p.paragraph(hidden)).paragraph('Depois'), {
          preview: true,
        }),
      );
      return bodyTexts(pages[0]!).find((t) => t.text === 'Depois')?.y;
    };
    expect(await after('curto')).toBe(await after(LOREM.repeat(5)));
  });
});

describe('PdfBuilder: trecho bloqueado (locked), pior caso', () => {
  /** Marcadores ASCII de uma palavra só (a quebra de linha nunca os parte ao meio). */
  const MARKERS = ['Zzqsegredonome', 'Zzqsegredodoc', '98765432100'];
  const fillWithSecrets = (b: PdfBuilder) =>
    b
      .heading('Recibo')
      .paragraph(LOREM)
      .locked((p) =>
        p
          .paragraph(`Texto ${MARKERS[0]} bloqueado`)
          .signature(MARKERS[0]!, `${MARKERS[1]} ${MARKERS[2]}`),
      )
      .paragraph('Depois do trecho.');

  /** Onde cada marcador aparece no arquivo (em qualquer codificação). */
  async function markersFoundIn(bytes: Uint8Array): Promise<string[]> {
    const dump = await everythingInPdf(bytes);
    return MARKERS.filter((m) => encodingsOf(m).some((e) => dump.includes(e)));
  }

  /** Página e retângulo de cada caixa do trecho bloqueado (uma por página no máximo, aqui). */
  function lockedBoxes(pages: PageContent[]) {
    return pages.flatMap((page, index) =>
      page.rects.map((rect) => ({
        index,
        rect,
        label: bodyTexts(page).find((t) => t.text === LOCKED_TEXT),
      })),
    );
  }

  it('na prévia, a função do trecho nem é executada', async () => {
    const draw = vi.fn();

    await build((b) => b.paragraph('x').locked(draw), { preview: true });

    expect(draw).not.toHaveBeenCalled();
  });

  it('no PDF final, a função do trecho é executada uma vez, com o próprio builder', async () => {
    const draw = vi.fn();
    let builder: PdfBuilder | undefined;

    await build(
      (b) => {
        builder = b;
        b.locked(draw);
      },
      { preview: false },
    );

    expect(draw).toHaveBeenCalledOnce();
    expect(draw).toHaveBeenCalledWith(builder);
  });

  it('na prévia, o conteúdo bloqueado não está em nenhum lugar do arquivo (streams descomprimidos, objetos, metadados, bytes crus)', async () => {
    const bytes = await build(fillWithSecrets, { preview: true });

    expect(await markersFoundIn(bytes)).toEqual([]);
  });

  it('controle da busca: no PDF final, os mesmos marcadores são encontrados', async () => {
    const bytes = await build(fillWithSecrets, { preview: false });

    expect(await markersFoundIn(bytes)).toEqual(MARKERS);
  });

  it('controle da busca: o título dos metadados (UTF-16) é encontrado no arquivo', async () => {
    const dump = await everythingInPdf(
      await build((b) => b.paragraph('x'), { title: 'Zzqtitulo' }),
    );

    expect(encodingsOf('Zzqtitulo').some((e) => dump.includes(e))).toBe(true);
  });

  it('no PDF final não há caixa nem o texto da caixa', async () => {
    const bytes = await build(fillWithSecrets, { preview: false });
    const { pages } = await readPdf(bytes);

    expect(pages.flatMap((p) => p.rects)).toEqual([]);
    const dump = await everythingInPdf(bytes);
    const lockedHex = Buffer.from(LOCKED_TEXT, 'latin1').toString('hex');
    expect(dump).not.toContain(lockedHex);
  });

  it('na prévia, a caixa ocupa a largura da área de conteúdo e o texto fica dentro dela', async () => {
    const { pages } = await readPdf(await build(fillWithSecrets, { preview: true }));

    const [box] = lockedBoxes(pages);
    expect(box!.rect.x).toBeCloseTo(LAYOUT.margin, 2);
    expect(box!.rect.width).toBeCloseTo(LAYOUT.contentWidth, 2);
    expect(box!.label!.y).toBeGreaterThan(box!.rect.y);
    expect(box!.label!.y).toBeLessThan(box!.rect.y + box!.rect.height);
  });

  it('a caixa nunca é partida entre páginas nem invade o rodapé, em qualquer posição perto do fim', async () => {
    const pageCounts = new Set<number>();
    for (const offset of OFFSETS) {
      const { pages } = await readPdf(
        await build(
          (b) =>
            b
              .paragraph('Início.')
              .space(offset)
              .locked(() => {}),
          { preview: true },
        ),
      );
      pageCounts.add(pages.length);
      const boxes = lockedBoxes(pages);
      expect({ offset, boxes: boxes.length }).toEqual({ offset, boxes: 1 });
      const { index, rect, label } = boxes[0]!;
      // Caixa e texto na mesma página, inteiros dentro da área útil.
      expect({ offset, label: label !== undefined }).toEqual({ offset, label: true });
      expect(rect.y, `offset ${offset}`).toBeGreaterThanOrEqual(LAYOUT.bottom - TOLERANCE);
      expect(rect.y + rect.height, `offset ${offset}`).toBeLessThanOrEqual(LAYOUT.top + TOLERANCE);
      // Se foi para a segunda página, a primeira não ficou vazia e a caixa abre a página.
      if (index === 1) expect(rect.y + rect.height).toBeCloseTo(LAYOUT.top, 2);
      const empty = pages.flatMap((p, i) => (hasContent(p) ? [] : [i + 1]));
      expect({ offset, emptyPages: empty }).toEqual({ offset, emptyPages: [] });
    }
    expect([...pageCounts].sort(), 'a varredura cruza a quebra de página').toEqual([1, 2]);
  });

  it('a caixa tem a mesma altura em qualquer página e com qualquer conteúdo escondido', async () => {
    const heights = new Set<number>();
    for (const hidden of ['', 'curto', LOREM.repeat(20), 'W'.repeat(2000)]) {
      for (const offset of [0, 600, 690]) {
        const { pages } = await readPdf(
          await build((b) => b.space(offset).locked((p) => p.paragraph(hidden)), {
            preview: true,
          }),
        );
        for (const { rect } of lockedBoxes(pages)) heights.add(Number(rect.height.toFixed(3)));
      }
    }
    expect(heights.size).toBe(1);
  });

  it('na prévia, conteúdo escondido que daria mais de MAX_PAGES páginas não estoura o teto', async () => {
    const huge = 'x\n'.repeat(5000); // no final, isto passaria de MAX_PAGES
    const preview = await readPdf(
      await build((b) => b.locked((p) => p.paragraph(huge)), { preview: true }),
    );
    expect(preview.pages).toHaveLength(1);

    const builder = await PdfBuilder.create({ title: 'x', preview: false, createdAt: CREATED_AT });
    expect(() => builder.locked((p) => p.paragraph(huge))).toThrow(PdfTooLongError);
  });

  it('vários trechos bloqueados viram várias caixas, e a prévia continua com marca d’água e rodapé de prévia em todas as páginas', async () => {
    const { pages } = await readPdf(
      await build(
        (b) => {
          for (let i = 0; i < 30; i++) b.paragraph(LOREM).locked(() => {});
        },
        { preview: true },
      ),
    );

    expect(pages.length).toBeGreaterThan(1);
    expect(lockedBoxes(pages)).toHaveLength(30);
    for (const page of pages) {
      expect(page.texts.some((t) => t.text === WATERMARK_TEXT && t.rotated)).toBe(true);
      expect(textsOf(page)).toContain(`${PREVIEW_FOOTER} ${LEGAL_NOTICE}`);
    }
  });
});
