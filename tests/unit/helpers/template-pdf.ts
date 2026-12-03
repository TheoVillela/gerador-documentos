/**
 * Ajudantes comuns aos testes dos templates (texto do PDF, busca de marcadores,
 * snapshot estrutural e textos de pior caso).
 */
import { createHash } from 'node:crypto';
import { WATERMARK_TEXT } from '../../../src/domain/pdf';
import { bodyTexts, encodingsOf, everythingInPdf, type PageContent } from './pdf-reader';

/** Data fixa, em segundos inteiros (precisão da data no PDF). */
export const CREATED_AT = new Date('2026-12-03T15:00:00Z');

/*
 * CPFs e CNPJs fictícios com dígito verificador válido, sem relação com pessoas
 * ou empresas reais.
 */
export const CPF_A = '529.982.247-25';
export const CPF_B = '111.444.777-35';
export const CPF_C = '390.533.447-05';
export const CNPJ_NUMERIC = '11.222.333/0001-81';
export const CNPJ_ALPHANUMERIC = '12.ABC.345/01DE-35';

/** Todo o texto do corpo (sem marca d'água), em ordem, unido por espaço. */
export const allText = (pages: PageContent[]) =>
  pages.flatMap((p) => bodyTexts(p).map((t) => t.text)).join(' ');

export const watermarks = (page: PageContent) =>
  page.texts.filter((t) => t.text === WATERMARK_TEXT);

/** Marcadores (ASCII) encontrados em QUALQUER lugar do arquivo. */
export async function markersFoundIn(bytes: Uint8Array, markers: string[]): Promise<string[]> {
  const dump = await everythingInPdf(bytes);
  return markers.filter((m) => encodingsOf(m).some((e) => dump.includes(e)));
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Texto, posição e fonte de cada linha, e as linhas desenhadas, página a página. */
export function layoutSnapshot(pages: PageContent[]) {
  return pages.map((p) => ({
    texts: bodyTexts(p).map((t) => [t.text, +t.x.toFixed(2), +t.y.toFixed(2), t.font, t.size]),
    lines: p.lines.map((l) => [l.x1, l.y1, l.x2, l.y2].map((n) => +n.toFixed(2))),
  }));
}

/** "W" é a letra mais larga da Times: palavras sem espaço forçam a quebra por caractere. */
export const noSpaces = (n: number) => 'W'.repeat(n);
/** Palavras longas com acento e espaço (quebra por palavra, linhas mais cheias). */
export const accentedWords = (n: number) =>
  'WÇÃÉMWÇÃÉM '
    .repeat(Math.ceil(n / 11))
    .slice(0, n)
    .trim();
/** Palavras pouco maiores que meia linha: uma palavra por linha (pior caso da quebra). */
export const halfLineWords = (n: number) =>
  `${'W'.repeat(24)} `
    .repeat(Math.ceil(n / 25))
    .slice(0, n)
    .trim();

export const FILLERS = [
  ['palavras gigantes sem espaço', noSpaces],
  ['palavras longas com acento e espaço', accentedWords],
  ['palavras de meia linha', halfLineWords],
] as const;

/**
 * Maior valor por extenso dentro do teto do campo de dinheiro (R$ 10.000.000,00).
 */
export const LONGEST_AMOUNT = 947_747_777;

/** Só o texto do documento (sem marca d'água nem rodapé), para conferir parágrafos que cruzam páginas. */
export const contentText = (pages: PageContent[]) =>
  pages
    .flatMap((p) => bodyTexts(p).filter((t) => t.size > 8))
    .map((t) => t.text)
    .join(' ');

/**
 * Texto do documento como a pessoa lê: cada pedaço desenhado sem as pontas em
 * branco (o rótulo "LOCADOR: " é desenhado com espaço no fim, separado do valor).
 */
export const readableText = (pages: PageContent[]) =>
  pages
    .flatMap((p) => bodyTexts(p).filter((t) => t.size > 8))
    .map((t) => t.text.trim())
    .filter((t) => t !== '')
    .join(' ');

/**
 * Regras de texto bem formado que valem para qualquer documento, em qualquer
 * combinação de opções. Cada regra tem um nome legível para a falha dizer o que quebrou.
 */
const TEXT_RULES: readonly (readonly [string, RegExp])[] = [
  ['valor ausente (undefined, null, NaN, [object])', /\b(?:undefined|null|NaN)\b|\[object/],
  ['espaço duplo', / {2}/],
  ['espaço antes de pontuação', / [.,;:!?)]/],
  // ".," é permitido: abreviação seguida de vírgula ("Ltda., pessoa jurídica").
  ['pontuação dupla', /[,;:][.,;:]|(?<!\.)\.\.(?!\.)/],
  ['parênteses vazios', /\(\s*\)/],
  ['espaço depois de abrir parêntese', /\( /],
];

/** Lista os problemas de redação encontrados no texto (vazia = texto bem formado). */
export function textProblems(text: string): string[] {
  const problems = TEXT_RULES.filter(([, re]) => re.test(text)).map(
    ([name, re]) => `${name}: "${text.match(re)?.[0]}" em "…${around(text, re)}…"`,
  );
  const open = text.split('(').length;
  const close = text.split(')').length;
  if (open !== close)
    problems.push(`parênteses desbalanceados (${open - 1} "(" e ${close - 1} ")")`);
  return problems;
}

function around(text: string, re: RegExp): string {
  const at = text.search(re);
  return text.slice(Math.max(0, at - 30), at + 30);
}

/** Produto cartesiano das opções: todas as combinações, como lista de objetos. */
export function combinations<T extends Record<string, readonly unknown[]>>(
  options: T,
): { [K in keyof T]: T[K][number] }[] {
  return Object.entries(options).reduce<Record<string, unknown>[]>(
    (acc, [key, values]) => acc.flatMap((combo) => values.map((v) => ({ ...combo, [key]: v }))),
    [{}],
  ) as { [K in keyof T]: T[K][number] }[];
}
