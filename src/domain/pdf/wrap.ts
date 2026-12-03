/** O mínimo que a quebra de linha precisa saber da fonte (facilita testar sem PDF). */
export interface TextMeasurer {
  widthOfTextAtSize(text: string, size: number): number;
}

/**
 * Quebra o texto em linhas que cabem em `maxWidth`.
 * - Respeita as quebras de linha do próprio texto (`\n`); linha vazia vira `''`.
 * - Quebra entre palavras; palavra maior que a linha inteira é cortada no meio
 *   (um "AAAA…" sem espaço não pode sair da página).
 */
export function wrapText(
  text: string,
  font: TextMeasurer,
  size: number,
  maxWidth: number,
): string[] {
  // Largura negativa (ex.: rótulo de `field` mais largo que a página) faria o corte
  // de palavra empurrar '' para sempre: falha alto em vez de travar o Worker.
  if (!(maxWidth >= 0)) throw new RangeError(`maxWidth inválido: ${maxWidth}`);
  const width = (s: string) => font.widthOfTextAtSize(s, size);
  const lines: string[] = [];

  // Desempenho (limite de CPU do Worker): medir a linha inteira a cada palavra nova
  // custa O(palavras²) por linha. Aqui cada linha é escolhida por busca exponencial +
  // binária no número de palavras, medindo sempre a linha exata (o pdf-lib aplica
  // kerning, então somar larguras de palavras soltas não seria exato).
  // Premissa da busca: a largura das k primeiras palavras cresce com k. Vale para
  // fontes reais (o kerning é bem menor que a largura de um espaço + uma letra), e a
  // linha escolhida é sempre medida exata, então nunca passa de `maxWidth`.
  let guess = 8;
  for (const rawLine of text.split('\n')) {
    const words = rawLine.split(' ').filter((w) => w !== '');
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let i = 0;
    while (i < words.length) {
      const fits = (count: number) => width(words.slice(i, i + count).join(' ')) <= maxWidth;
      if (!fits(1)) {
        // Palavra sozinha maior que a linha: corta em pedaços que cabem; a sobra
        // continua como primeira palavra da próxima linha.
        let rest = words[i];
        while (width(rest) > maxWidth) {
          const cut = longestFittingPrefix(rest, width, maxWidth);
          lines.push(rest.slice(0, cut));
          rest = rest.slice(cut);
        }
        if (rest === '') {
          i++;
        } else {
          words[i] = rest;
        }
        continue;
      }
      const remaining = words.length - i;
      // Invariante: `lo` palavras cabem; `hi` palavras não cabem (ou passam do fim).
      let lo = 1;
      let hi = remaining + 1;
      let probe = Math.min(Math.max(guess, 2), remaining);
      while (probe > lo && probe < hi) {
        if (fits(probe)) {
          lo = probe;
          probe = Math.min(probe * 2, remaining);
        } else {
          hi = probe;
        }
      }
      while (hi - lo > 1) {
        const mid = (lo + hi) >>> 1;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      lines.push(words.slice(i, i + lo).join(' '));
      i += lo;
      guess = lo;
    }
  }
  return lines;
}

/** Maior prefixo (pelo menos 1 caractere) que cabe em `maxWidth`, por busca binária. */
function longestFittingPrefix(
  word: string,
  width: (s: string) => number,
  maxWidth: number,
): number {
  let lo = 1;
  let hi = word.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (width(word.slice(0, mid)) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
