/**
 * Motor de PDF: monta documentos A4 com pdf-lib, de cima para baixo, com quebra
 * de página automática. Os templates (src/templates/<doc>/render.ts) só chamam
 * estes helpers; nenhum template desenha no PDF diretamente.
 *
 * Segurança:
 * - todo texto passa por `page.drawText`, que codifica o texto em hexadecimal
 *   (nunca montamos o content stream à mão);
 * - fontes padrão do PDF (Times), codificação WinAnsi: o validador de texto
 *   (br.ts) só aceita caracteres que elas desenham (tests/unit/domain/pdf/glyphs);
 * - nunca chame `PDFDocument.load` com arquivo vindo de usuário: o pdf-lib não
 *   recebe correções desde 2021 e o parser é a parte mais exposta. Aqui ele só cria.
 */
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { wrapText } from './wrap';

/** Medidas da página, em pontos (1 pt = 1/72 polegada). Exportadas para os testes. */
export const LAYOUT = (() => {
  const width = 595.28; // A4
  const height = 841.89;
  const margin = 56.7; // 2 cm
  const footerHeight = 36;
  return {
    width,
    height,
    margin,
    contentWidth: width - 2 * margin,
    /** Nenhum conteúdo desce abaixo disto (o rodapé fica embaixo). */
    bottom: margin + footerHeight,
    top: height - margin,
    footerY: margin / 2,
  } as const;
})();
export const PAGE_WIDTH = LAYOUT.width;
export const PAGE_HEIGHT = LAYOUT.height;

/**
 * Teto de páginas. Com entrada válida nenhum documento chega perto disto; o teto
 * existe para que uma entrada patológica (ex.: textarea cheio de linhas em branco)
 * falhe rápido em vez de estourar o limite de CPU do Worker.
 */
export const MAX_PAGES = 12;

const SIZE = { title: 16, subtitle: 12, body: 11, footer: 8 };
const LINE_HEIGHT = 1.45;
const BODY_LINE = SIZE.body * LINE_HEIGHT;
const TEXT_COLOR = rgb(0.1, 0.1, 0.1);
const MUTED_COLOR = rgb(0.4, 0.4, 0.4);

export const LEGAL_NOTICE = 'Modelo de documento. Não substitui orientação jurídica.';
export const WATERMARK_TEXT = 'PRÉVIA - SEM VALOR';
export const PREVIEW_FOOTER = 'PRÉVIA - documento liberado após o pagamento.';
/** Texto da caixa que substitui um trecho bloqueado na prévia (`PdfBuilder.locked`). */
export const LOCKED_TEXT = 'Trecho liberado após o pagamento';
/** Altura fixa da caixa do trecho bloqueado, em pontos (ver `PdfBuilder.locked`). */
const LOCKED_HEIGHT = 3 * SIZE.body * LINE_HEIGHT;
const LOCKED_FILL = rgb(0.94, 0.94, 0.94);

export class PdfTooLongError extends Error {
  override name = 'PdfTooLongError';
  constructor() {
    super(`O documento passou de ${MAX_PAGES} páginas.`);
  }
}

export interface PdfOptions {
  /**
   * Vai para os metadados do arquivo (título no leitor de PDF). Use o nome do
   * tipo de documento (meta do template), NUNCA dado da pessoa: metadados viajam
   * com o arquivo e ninguém lembra de revisá-los.
   */
  title: string;
  /** `true` na prévia: marca d'água diagonal em todas as páginas e aviso no rodapé. */
  preview: boolean;
  /** Data de criação gravada nos metadados (venha do `Clock`, não de `new Date()`). */
  createdAt: Date;
}

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

export class PdfBuilder {
  private page: PDFPage;
  private y: number = LAYOUT.top;
  private finished = false;

  private constructor(
    private readonly doc: PDFDocument,
    private readonly fonts: Fonts,
    private readonly options: PdfOptions,
  ) {
    this.page = this.newPage();
  }

  static async create(options: PdfOptions): Promise<PdfBuilder> {
    // updateMetadata: false — senão o pdf-lib grava as datas com `new Date()` escondido.
    const doc = await PDFDocument.create({ updateMetadata: false });
    const fonts: Fonts = {
      regular: await doc.embedFont(StandardFonts.TimesRoman),
      bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    };
    return new PdfBuilder(doc, fonts, options);
  }

  /** Título centralizado, em negrito. Não fica sozinho no pé da página. */
  heading(text: string): this {
    this.keepWithNext(text, this.fonts.bold, SIZE.title);
    this.writeLines(text, this.fonts.bold, SIZE.title, 'center');
    this.space(SIZE.body);
    return this;
  }

  /** Subtítulo de seção, em negrito. Não fica sozinho no pé da página. */
  subheading(text: string): this {
    this.space(SIZE.body / 2);
    this.keepWithNext(text, this.fonts.bold, SIZE.subtitle);
    this.writeLines(text, this.fonts.bold, SIZE.subtitle, 'left');
    this.space(SIZE.body / 3);
    return this;
  }

  /** Parágrafo com quebra de linha automática. */
  paragraph(text: string): this {
    this.writeLines(text, this.fonts.regular, SIZE.body, 'left');
    this.space(SIZE.body / 2);
    return this;
  }

  /** "Rótulo: valor", com o rótulo em negrito e o valor quebrando linha embaixo dele. */
  field(label: string, value: string): this {
    const labelText = `${label}: `;
    const labelWidth = this.fonts.bold.widthOfTextAtSize(labelText, SIZE.body);
    const lines = wrapText(value, this.fonts.regular, SIZE.body, LAYOUT.contentWidth - labelWidth);
    lines.forEach((line, i) => {
      this.ensureSpace(BODY_LINE);
      this.y -= BODY_LINE;
      if (i === 0) {
        this.draw(labelText, LAYOUT.margin, this.fonts.bold, SIZE.body);
      }
      this.draw(line, LAYOUT.margin + labelWidth, this.fonts.regular, SIZE.body);
    });
    this.space(SIZE.body / 3);
    return this;
  }

  /** Linha de assinatura com nome (e um detalhe, ex.: CPF) embaixo. Nunca é partida entre páginas. */
  signature(name: string, detail?: string): this {
    // Nome ou detalhe longos quebram em várias linhas: o bloco conta todas elas.
    const textLines = this.lineCount(name) + (detail ? this.lineCount(detail) : 0);
    this.ensureSpace((2 + textLines) * BODY_LINE);
    this.y -= 2 * BODY_LINE;
    const lineWidth = LAYOUT.contentWidth * 0.6;
    const x = (LAYOUT.width - lineWidth) / 2;
    this.page.drawLine({
      start: { x, y: this.y },
      end: { x: x + lineWidth, y: this.y },
      thickness: 0.7,
      color: TEXT_COLOR,
    });
    this.writeLines(name, this.fonts.regular, SIZE.body, 'center');
    if (detail) this.writeLines(detail, this.fonts.regular, SIZE.body, 'center');
    this.space(SIZE.body);
    return this;
  }

  /**
   * Trecho que só sai no PDF pago (ex.: frase de quitação, assinatura).
   *
   * No PDF final, só executa `draw(this)`. Na prévia, `draw` NÃO é executado: o
   * conteúdo nunca entra nos bytes do arquivo, então remover a marca d'água (ou
   * extrair o texto) não entrega o documento. No lugar sai uma caixa de altura
   * FIXA com `LOCKED_TEXT`; a altura não depende do conteúdo escondido, para a
   * prévia não revelar o tamanho do trecho (ex.: o comprimento de um nome).
   * Consequência: na prévia, o que vem depois pode cair em outra posição ou
   * página do que no final; a prévia mostra o layout aproximado, não o exato.
   */
  locked(draw: (pdf: this) => void): this {
    if (!this.options.preview) {
      draw(this);
      return this;
    }
    this.ensureSpace(LOCKED_HEIGHT);
    this.y -= LOCKED_HEIGHT;
    this.page.drawRectangle({
      x: LAYOUT.margin,
      y: this.y,
      width: LAYOUT.contentWidth,
      height: LOCKED_HEIGHT,
      color: LOCKED_FILL,
      borderColor: MUTED_COLOR,
      borderWidth: 0.7,
    });
    const font = this.fonts.regular;
    const width = font.widthOfTextAtSize(LOCKED_TEXT, SIZE.body);
    this.page.drawText(LOCKED_TEXT, {
      x: (LAYOUT.width - width) / 2,
      // Centro vertical aproximado: a linha de base fica ~1/3 do corpo abaixo do meio.
      y: this.y + LOCKED_HEIGHT / 2 - SIZE.body / 3,
      font,
      size: SIZE.body,
      color: MUTED_COLOR,
    });
    this.space(SIZE.body / 2);
    return this;
  }

  /**
   * Espaço vertical, em pontos. Nunca abre página: só desce o cursor (no máximo
   * até o fim da área útil). Quem abre página é o próximo conteúdo que não couber;
   * assim um espaço no fim do documento não gera uma página só com rodapé.
   */
  space(points: number = SIZE.body): this {
    this.y = Math.max(this.y - points, LAYOUT.bottom);
    return this;
  }

  /** Rodapé (aviso jurídico + paginação), marca d'água se for prévia, metadados e bytes. */
  async finish(): Promise<Uint8Array> {
    if (this.finished) throw new Error('PdfBuilder.finish() já foi chamado.');
    this.finished = true;
    const pages = this.doc.getPages();
    pages.forEach((page, i) => {
      this.drawFooter(page, i + 1, pages.length);
      if (this.options.preview) this.drawWatermark(page);
    });
    this.doc.setTitle(this.options.title);
    this.doc.setProducer('gerador-documentos');
    this.doc.setCreator('gerador-documentos');
    this.doc.setCreationDate(this.options.createdAt);
    this.doc.setModificationDate(this.options.createdAt);
    return this.doc.save();
  }

  private newPage(): PDFPage {
    if (this.doc.getPageCount() >= MAX_PAGES) throw new PdfTooLongError();
    return this.doc.addPage([LAYOUT.width, LAYOUT.height]);
  }

  /** Abre página nova se `height` não couber acima do rodapé. */
  private ensureSpace(height: number) {
    if (this.y - height < LAYOUT.bottom) {
      this.page = this.newPage();
      this.y = LAYOUT.top;
    }
  }

  /** Reserva o título inteiro + duas linhas de corpo, para o título não ficar órfão. */
  private keepWithNext(text: string, font: PDFFont, size: number) {
    const titleLines = wrapText(text, font, size, LAYOUT.contentWidth).length;
    this.ensureSpace(titleLines * size * LINE_HEIGHT + 2 * BODY_LINE);
  }

  private lineCount(text: string): number {
    return wrapText(text, this.fonts.regular, SIZE.body, LAYOUT.contentWidth).length;
  }

  private writeLines(text: string, font: PDFFont, size: number, align: 'left' | 'center') {
    const lineHeight = size * LINE_HEIGHT;
    for (const line of wrapText(text, font, size, LAYOUT.contentWidth)) {
      this.ensureSpace(lineHeight);
      this.y -= lineHeight;
      const x =
        align === 'center'
          ? (LAYOUT.width - font.widthOfTextAtSize(line, size)) / 2
          : LAYOUT.margin;
      this.draw(line, x, font, size);
    }
  }

  private draw(text: string, x: number, font: PDFFont, size: number) {
    if (text === '') return;
    this.page.drawText(text, { x, y: this.y, font, size, color: TEXT_COLOR });
  }

  private drawFooter(page: PDFPage, number: number, total: number) {
    const y = LAYOUT.footerY;
    const font = this.fonts.regular;
    const notice = this.options.preview ? `${PREVIEW_FOOTER} ${LEGAL_NOTICE}` : LEGAL_NOTICE;
    page.drawText(notice, { x: LAYOUT.margin, y, font, size: SIZE.footer, color: MUTED_COLOR });
    const pageLabel = `Página ${number} de ${total}`;
    const width = font.widthOfTextAtSize(pageLabel, SIZE.footer);
    page.drawText(pageLabel, {
      x: LAYOUT.width - LAYOUT.margin - width,
      y,
      font,
      size: SIZE.footer,
      color: MUTED_COLOR,
    });
  }

  /**
   * Texto diagonal repetido em grade, cobrindo a página inteira. Usa a mesma fonte
   * do corpo (não dá para filtrar a marca d'água pela fonte). É só um obstáculo:
   * quem tem o arquivo pode editá-lo (ver docs/architecture.md, decisão da prévia).
   */
  private drawWatermark(page: PDFPage) {
    const size = 28;
    const font = this.fonts.bold;
    const textWidth = font.widthOfTextAtSize(WATERMARK_TEXT, size);
    const stepX = textWidth * 0.8;
    const stepY = 160;
    for (let y = -LAYOUT.height / 2; y < LAYOUT.height; y += stepY) {
      for (let x = -textWidth; x < LAYOUT.width; x += stepX) {
        page.drawText(WATERMARK_TEXT, {
          x,
          y,
          font,
          size,
          color: rgb(0.75, 0.1, 0.1),
          opacity: 0.2,
          rotate: degrees(35),
        });
      }
    }
  }
}
