/**
 * Contrato entre o validador de texto (br.ts) e as fontes do PDF.
 * Todo caractere que o formulário aceita precisa ser desenhável pelas fontes padrão
 * (Times/Helvetica, codificação WinAnsi). Se alguém ampliar a allowlist com um
 * caractere que a fonte não tem, o drawText lançaria erro na hora de gerar o PDF
 * já pago; este teste pega isso antes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import { hasOnlyAllowedChars } from '../../../../src/domain/validation/br';

/** Varre o plano multilíngue básico (BMP); o validador recusa tudo acima dele. */
function allowedCharacters(multiline: boolean): string[] {
  const chars: string[] = [];
  for (let cp = 0x20; cp <= 0xffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue; // metades de surrogate, não são caracteres
    const ch = String.fromCodePoint(cp);
    if (hasOnlyAllowedChars(ch, multiline)) chars.push(ch);
  }
  return chars;
}

const fontNames = [
  ['Times-Roman (texto)', StandardFonts.TimesRoman],
  ['Times-Bold (títulos, rótulos e marca d’água)', StandardFonts.TimesRomanBold],
] as const;

describe('cobertura de glifos: allowlist do validador x fontes do PDF', () => {
  const fonts = new Map<string, PDFFont>();
  const allowed = allowedCharacters(false);

  beforeAll(async () => {
    const doc = await PDFDocument.create();
    for (const [, name] of fontNames) fonts.set(name, await doc.embedFont(name));
  });

  it('a varredura encontra os caracteres esperados (sanidade do próprio teste)', () => {
    expect(allowed).toContain('a');
    expect(allowed).toContain('ç');
    expect(allowed).toContain('Œ');
    expect(allowed).toContain('—');
    expect(allowed.length).toBeGreaterThan(150);
  });

  it.each(fontNames)('%s codifica todo caractere aceito pelo validador', (_, name) => {
    const font = fonts.get(name)!;
    const missing = allowed.filter((ch) => {
      try {
        font.encodeText(ch);
        return false;
      } catch {
        return true;
      }
    });
    expect(missing.map((ch) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`)).toEqual([]);
  });

  it.each(fontNames)('%s mede a largura de todo caractere aceito (sem NaN)', (_, name) => {
    const font = fonts.get(name)!;
    for (const ch of allowed) {
      expect(Number.isFinite(font.widthOfTextAtSize(ch, 11))).toBe(true);
    }
  });

  it('campo de várias linhas aceita só a quebra de linha a mais', () => {
    const extra = allowedCharacters(true).filter((ch) => !allowed.includes(ch));
    expect(extra).toEqual([]); // \n (0x0A) fica abaixo de 0x20; a varredura não o inclui
    expect(hasOnlyAllowedChars('\n', true)).toBe(true);
  });

  it.each([
    ['Ł (polonês)', 0x141],
    ['ő (húngaro)', 0x151],
    ['ş (turco)', 0x15f],
    ['ą (polonês)', 0x105],
    ['č (tcheco)', 0x10d],
    ['ğ (turco)', 0x11f],
  ])('recusa %s, que a fonte WinAnsi não desenha', (_, codePoint) => {
    const ch = String.fromCodePoint(codePoint);
    expect(hasOnlyAllowedChars(ch, false)).toBe(false);
    expect(() => fonts.get(StandardFonts.TimesRoman)!.encodeText(ch)).toThrow();
  });
});
