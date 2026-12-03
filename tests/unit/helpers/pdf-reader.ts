/**
 * Leitor mínimo de PDF para os testes: abre o arquivo com pdf-lib, descomprime os
 * content streams de cada página e devolve o texto desenhado (com posição e fonte)
 * e as linhas retas. Não é um extrator de PDF genérico: entende só o que o
 * `page.drawText` / `page.drawLine` da pdf-lib escrevem.
 *
 * O `drawText` grava o texto em hexadecimal na codificação WinAnsi (`<52656369626F> Tj`).
 * Para comparar com texto legível, montamos a tabela inversa byte -> caractere
 * pedindo à própria fonte para codificar cada caractere que ela conhece.
 */
import {
  PDFArray,
  PDFDocument,
  PDFRawStream,
  StandardFonts,
  decodePDFRawStream,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';

export interface TextItem {
  text: string;
  x: number;
  y: number;
  /** Nome da fonte padrão (ex.: 'Times-Roman', 'Times-Bold'). */
  font: string;
  size: number;
  /** `true` quando a matriz de texto tem rotação (a marca d'água é diagonal). */
  rotated: boolean;
}

export interface LineItem {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Retângulo do `page.drawRectangle` (posição já transladada para a página). */
export interface RectItem {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageContent {
  texts: TextItem[];
  lines: LineItem[];
  rects: RectItem[];
  /** Content stream descomprimido, cru (para buscas por bytes). */
  raw: string;
}

export interface ReadPdf {
  doc: PDFDocument;
  pages: PageContent[];
}

let winAnsiDecoder: Map<number, string> | undefined;
let measureFonts: Record<string, PDFFont> | undefined;

async function loadFonts() {
  if (measureFonts) return measureFonts;
  const doc = await PDFDocument.create();
  measureFonts = {
    'Times-Roman': await doc.embedFont(StandardFonts.TimesRoman),
    'Times-Bold': await doc.embedFont(StandardFonts.TimesRomanBold),
  };
  return measureFonts;
}

async function decoder(): Promise<Map<number, string>> {
  if (winAnsiDecoder) return winAnsiDecoder;
  const font = (await loadFonts())['Times-Roman'];
  const map = new Map<number, string>();
  for (let cp = 0x20; cp <= 0xffff; cp++) {
    const ch = String.fromCodePoint(cp);
    try {
      const hex = font.encodeText(ch).toString(); // '<E7>'
      const byte = parseInt(hex.slice(1, -1), 16);
      if (!map.has(byte)) map.set(byte, ch);
    } catch {
      // caractere fora da WinAnsi: a fonte não desenha
    }
  }
  winAnsiDecoder = map;
  return map;
}

/** Largura do texto com a mesma fonte padrão usada no PDF. */
export async function widthOf(text: string, font: string, size: number): Promise<number> {
  const f = (await loadFonts())[font];
  if (!f) throw new Error(`fonte desconhecida no teste: ${font}`);
  return f.widthOfTextAtSize(text, size);
}

function pageStreams(doc: PDFDocument, page: PDFPage): string {
  const contents = page.node.Contents();
  if (!contents) return '';
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
  return refs
    .map((ref) => {
      const stream = doc.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) throw new Error('content stream inesperado');
      return new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
    })
    .join('\n');
}

function parsePage(raw: string, decode: Map<number, string>): PageContent {
  const texts: TextItem[] = [];
  const lines: LineItem[] = [];
  let font = '';
  let size = 0;
  let matrix = [1, 0, 0, 1, 0, 0];
  let lastMove: [number, number] | undefined;

  for (const line of raw.split('\n')) {
    const tf = /^\/([A-Za-z-]+)-\d+ ([\d.]+) Tf$/.exec(line);
    if (tf) {
      font = tf[1]!;
      size = Number(tf[2]);
      continue;
    }
    const tm = /^(\S+) (\S+) (\S+) (\S+) (\S+) (\S+) Tm$/.exec(line);
    if (tm) {
      matrix = tm.slice(1).map(Number);
      continue;
    }
    const tj = /^<([0-9A-Fa-f]*)> Tj$/.exec(line);
    if (tj) {
      const hex = tj[1]!;
      let text = '';
      for (let i = 0; i < hex.length; i += 2) {
        const byte = parseInt(hex.slice(i, i + 2), 16);
        text += decode.get(byte) ?? '�';
      }
      texts.push({
        text,
        x: matrix[4]!,
        y: matrix[5]!,
        font,
        size,
        rotated: matrix[1] !== 0 || matrix[2] !== 0,
      });
      continue;
    }
    const m = /^(\S+) (\S+) m$/.exec(line);
    if (m) {
      lastMove = [Number(m[1]), Number(m[2])];
      continue;
    }
    const l = /^(\S+) (\S+) l$/.exec(line);
    if (l && lastMove) {
      lines.push({ x1: lastMove[0], y1: lastMove[1], x2: Number(l[1]), y2: Number(l[2]) });
    }
  }
  return { texts, lines, rects: parseRects(raw), raw };
}

/**
 * O `drawRectangle` da pdf-lib translada a origem (`1 0 0 1 x y cm`) e desenha o
 * contorno a partir de (0, 0): `0 0 m`, `0 h l`, `w h l`, `w 0 l`, `h`.
 *
 * A regex casa exatamente a sequência de operadores do `drawRectangle` da pdf-lib
 * 1.17.1 (versão fixada no package.json). Se outra versão mudar essa sequência, a
 * regex deixa de achar retângulos sem dar erro: as asserções negativas ("não há
 * caixa") passariam à toa. Elas só valem porque as positivas ("há a caixa da
 * prévia") quebram primeiro; ao atualizar a pdf-lib, confira essas antes.
 */
function parseRects(raw: string): RectItem[] {
  const re =
    /1 0 0 1 (\S+) (\S+) cm\n(?:1 0 0 1 0 0 cm\n)*0 0 m\n0 (\S+) l\n(\S+) \S+ l\n\S+ 0 l\nh\n/g;
  return [...raw.matchAll(re)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    height: Number(m[3]),
    width: Number(m[4]),
  }));
}

export async function readPdf(bytes: Uint8Array): Promise<ReadPdf> {
  // updateMetadata: false, senão a pdf-lib reescreve o Producer ao abrir o arquivo.
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const decode = await decoder();
  const pages = doc.getPages().map((page) => parsePage(pageStreams(doc, page), decode));
  return { doc, pages };
}

/** Texto desenhado na página que não é marca d'água, em ordem. */
export function bodyTexts(page: PageContent): TextItem[] {
  return page.texts.filter((t) => !t.rotated);
}

/**
 * Tudo o que o arquivo guarda, em texto, para procurar um dado em QUALQUER lugar:
 * cada objeto indireto (dicionários, metadados do Info, strings), com os streams
 * descomprimidos (content streams das páginas, object streams), mais os bytes crus
 * do arquivo. Sai em minúsculas, para a busca não depender de maiúsculas no hexadecimal.
 */
export async function everythingInPdf(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const parts = [new TextDecoder('latin1').decode(bytes)];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    parts.push(object.toString());
    if (object instanceof PDFRawStream) {
      parts.push(new TextDecoder('latin1').decode(decodePDFRawStream(object).decode()));
    }
  }
  return parts.join('\n').toLowerCase();
}

/**
 * As formas como `text` pode estar gravado num PDF da pdf-lib: literal, hexadecimal
 * WinAnsi (o `drawText`) e hexadecimal UTF-16BE (metadados como o título). Em minúsculas.
 * Só para texto ASCII (os marcadores dos testes), onde WinAnsi = latin1.
 */
export function encodingsOf(text: string): string[] {
  if (!/^[\x20-\x7e]*$/.test(text)) throw new Error(`marcador não ASCII no teste: ${text}`);
  const hex = (buf: Buffer) => buf.toString('hex');
  const utf16be = Buffer.from(text, 'utf16le').swap16();
  return [text, hex(Buffer.from(text, 'latin1')), hex(utf16be)].map((s) => s.toLowerCase());
}
