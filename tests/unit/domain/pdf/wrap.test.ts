import { beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import { wrapText, type TextMeasurer } from '../../../../src/domain/pdf';

/** Fonte falsa: cada caractere mede 1 ponto (o `size` é ignorado). Facilita contar. */
const monospace: TextMeasurer = { widthOfTextAtSize: (text) => text.length };

/** Remove todo espaço em branco: o que sobra tem que ser igual antes e depois da quebra. */
const withoutWhitespace = (s: string) => s.replace(/\s+/g, '');

describe('wrapText com fonte falsa (1 caractere = 1 ponto)', () => {
  it('mantém numa linha só o texto que cabe', () => {
    expect(wrapText('Recibo de aluguel', monospace, 11, 40)).toEqual(['Recibo de aluguel']);
  });

  it('aceita linha com largura exatamente igual ao limite', () => {
    expect(wrapText('abcde fghij', monospace, 11, 11)).toEqual(['abcde fghij']);
  });

  it('quebra entre palavras quando passa do limite por um caractere', () => {
    expect(wrapText('abcde fghijk', monospace, 11, 11)).toEqual(['abcde', 'fghijk']);
  });

  it('quebra um parágrafo em várias linhas sem passar do limite', () => {
    const text = 'O locatário pagará o aluguel até o quinto dia útil de cada mês ao locador';
    const lines = wrapText(text, monospace, 11, 20);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(20);
  });

  it('não perde nem troca a ordem de nenhuma palavra', () => {
    const text = 'O locatário pagará o aluguel até o quinto dia útil de cada mês ao locador';
    const lines = wrapText(text, monospace, 11, 20);
    expect(lines.join(' ')).toBe(text);
  });

  it('junta vários espaços seguidos em um só', () => {
    expect(wrapText('Maria    da   Silva', monospace, 11, 100)).toEqual(['Maria da Silva']);
  });

  it('descarta espaços no começo e no fim da linha', () => {
    expect(wrapText('   Maria da Silva   ', monospace, 11, 100)).toEqual(['Maria da Silva']);
  });

  it('corta no meio uma palavra maior que a linha inteira', () => {
    expect(wrapText('AAAAAAAAAAAAAAAAAAAAAAAAA', monospace, 11, 10)).toEqual([
      'AAAAAAAAAA',
      'AAAAAAAAAA',
      'AAAAA',
    ]);
  });

  it('continua a linha depois do pedaço final da palavra cortada', () => {
    expect(wrapText('ok ABCDEFGHIJKL fim', monospace, 11, 10)).toEqual([
      'ok',
      'ABCDEFGHIJ',
      'KL fim',
    ]);
  });

  it('respeita a quebra de linha (\\n) escrita pela pessoa', () => {
    expect(wrapText('linha 1\nlinha 2', monospace, 11, 100)).toEqual(['linha 1', 'linha 2']);
  });

  it('transforma linha em branco (parágrafo) em string vazia', () => {
    expect(wrapText('parágrafo 1\n\nparágrafo 2', monospace, 11, 100)).toEqual([
      'parágrafo 1',
      '',
      'parágrafo 2',
    ]);
  });

  it('trata linha só com espaços como linha em branco', () => {
    expect(wrapText('a\n   \nb', monospace, 11, 100)).toEqual(['a', '', 'b']);
  });

  it('devolve uma linha vazia para texto vazio', () => {
    expect(wrapText('', monospace, 11, 100)).toEqual(['']);
  });

  it('devolve uma linha vazia para texto só com espaços', () => {
    expect(wrapText('     ', monospace, 11, 100)).toEqual(['']);
  });

  it('com limite zero, termina e põe um caractere por linha', () => {
    expect(wrapText('abc', monospace, 11, 0)).toEqual(['a', 'b', 'c']);
  });

  it('recusa limite negativo (antes entrava em laço infinito)', () => {
    expect(() => wrapText('abc', monospace, 11, -1)).toThrow(RangeError);
  });

  it('recusa limite que não é número (NaN)', () => {
    expect(() => wrapText('abc', monospace, 11, Number.NaN)).toThrow(RangeError);
  });
});

describe('wrapText com a fonte Times de verdade', () => {
  let times: PDFFont;
  const size = 11;
  const maxWidth = 200;

  beforeAll(async () => {
    const doc = await PDFDocument.create();
    times = await doc.embedFont(StandardFonts.TimesRoman);
  });

  const contract =
    'Pelo presente instrumento particular, Fulana de Tal Exemplo, brasileira, ' +
    'solteira, residente na Rua das Acácias Fictícias, nº 123, apto. 45, ' +
    'Bairro Inventado, CEP 00000-000, doravante denominada LOCADORA, ' +
    'e Beltrano Ciclano Teste, doravante LOCATÁRIO, ajustam o seguinte:\n\n' +
    'Cláusula 1ª — O aluguel mensal é de R$ 1.234,56 (mil duzentos e trinta e quatro ' +
    'reais e cinquenta e seis centavos), com vencimento no dia 5 de cada mês.';

  it('nenhuma linha passa da largura máxima', () => {
    const lines = wrapText(contract, times, size, maxWidth);
    for (const line of lines) {
      expect(times.widthOfTextAtSize(line, size)).toBeLessThanOrEqual(maxWidth);
    }
  });

  it('não perde nenhum caractere do texto', () => {
    const lines = wrapText(contract, times, size, maxWidth);
    expect(withoutWhitespace(lines.join(' '))).toBe(withoutWhitespace(contract));
  });

  it('mantém a linha em branco entre os parágrafos', () => {
    const lines = wrapText(contract, times, size, maxWidth);
    expect(lines.filter((line) => line === '')).toHaveLength(1);
  });

  it('aproveita a linha: a próxima palavra não caberia na linha anterior', () => {
    const lines = wrapText(contract, times, size, maxWidth);
    for (let i = 0; i < lines.length - 1; i++) {
      // Fim de parágrafo: a próxima linha começa outro parágrafo, não conta.
      if (lines[i] === '' || lines[i + 1] === '') continue;
      const nextWord = lines[i + 1]!.split(' ')[0]!;
      const joined = `${lines[i]} ${nextWord}`;
      expect(times.widthOfTextAtSize(joined, size)).toBeGreaterThan(maxWidth);
    }
  });

  it('corta palavra gigante sem espaço em pedaços que cabem e sem perder letras', () => {
    const word = 'W'.repeat(300);
    const lines = wrapText(word, times, size, maxWidth);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(times.widthOfTextAtSize(line, size)).toBeLessThanOrEqual(maxWidth);
    }
    expect(lines.join('')).toBe(word);
  });

  it('corta palavra gigante usando o máximo da linha (cada pedaço + 1 letra não caberia)', () => {
    const word = 'abcdefghij'.repeat(30);
    const lines = wrapText(word, times, size, maxWidth);
    let consumed = 0;
    for (const line of lines.slice(0, -1)) {
      consumed += line.length;
      const oneMore = line + word[consumed];
      expect(times.widthOfTextAtSize(oneMore, size)).toBeGreaterThan(maxWidth);
    }
  });
});
