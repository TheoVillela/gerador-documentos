import { describe, expect, it } from 'vitest';
import { midSentence, months, partyName, sentence } from '../../../src/templates/shared/text';
import { textProblems } from '../helpers/template-pdf';

describe('sentence: fecha a frase com uma única pontuação final', () => {
  it.each([
    ['por Pix', 'por Pix.'],
    ['por Pix.', 'por Pix.'],
    ['por Pix!', 'por Pix!'],
    ['por Pix?', 'por Pix?'],
    ['por Pix,', 'por Pix.'],
    ['por Pix;', 'por Pix.'],
    ['por Pix:', 'por Pix.'],
    ['por Pix ,', 'por Pix.'],
    ['por Pix (à vista)', 'por Pix (à vista).'],
    ['por Pix (à vista.)', 'por Pix (à vista.)'],
    ['por "Pix"', 'por "Pix".'],
    ['por “Pix.”', 'por “Pix.”'],
    ['50% agora e 50% depois...', '50% agora e 50% depois...'],
  ])('%j vira %j', (input, expected) => {
    expect(sentence(input)).toBe(expected);
  });

  it('propriedade: qualquer texto + qualquer final de pontuação sai sem pontuação dupla', () => {
    // Sem espaço no fim: o schema (normalizeText) já entrega o texto aparado.
    const endings = ['', '.', ',', ';', ':', ' ,', ', ;', ';;', ',.', '.,', '"', '”', '!', '?'];
    for (const base of ['por Pix', 'à vista (Pix)', 'em 2 parcelas']) {
      for (const end of endings) {
        const text = base + end;
        expect(textProblems(sentence(text)), JSON.stringify(text)).toEqual([]);
        expect(sentence(text), JSON.stringify(text)).toMatch(/[.!?]["”’)]?$/);
      }
    }
  });
});

describe('midSentence: tira a pontuação final de um trecho no meio da frase', () => {
  it.each([
    ['Rua X, 1', 'Rua X, 1'],
    ['Rua X, 1.', 'Rua X, 1'],
    ['Rua X, 1 ., ;', 'Rua X, 1'],
    ['Rua X, 1...', 'Rua X, 1'],
    ['Rua X, 1 (fundos)', 'Rua X, 1 (fundos)'],
    ['Rua “X”', 'Rua “X”'],
    ['Rua X, 1!', 'Rua X, 1'],
    ['Rua X, 1?!', 'Rua X, 1'],
    ['Rua X, 1 ?', 'Rua X, 1'],
  ])('%j vira %j', (input, expected) => {
    expect(midSentence(input)).toBe(expected);
  });
});

describe('partyName: nome pronto para vir antes de uma vírgula', () => {
  it.each([
    ['Fulano de Tal', 'Fulano de Tal'],
    ['Fulano de Tal,', 'Fulano de Tal'],
    ['Fulano de Tal ;', 'Fulano de Tal'],
    ['Fulano de Tal:', 'Fulano de Tal'],
    ['Fulano de Tal , ;', 'Fulano de Tal'],
    ['Exemplo Ltda.', 'Exemplo Ltda.'],
    ['Exemplo S.A.', 'Exemplo S.A.'],
    ['Exemplo Ltda.,', 'Exemplo Ltda.'],
    ['Fulano (espólio)', 'Fulano (espólio)'],
  ])('%j vira %j', (input, expected) => {
    expect(partyName(input)).toBe(expected);
  });
});

describe('months: singular e plural', () => {
  it.each([
    [1, '1 mês'],
    [2, '2 meses'],
    [48, '48 meses'],
  ])('%i → %j', (n, expected) => {
    expect(months(n)).toBe(expected);
  });
});

describe('texto patológico roda em tempo linear', () => {
  /*
   * A versão anterior de `sentence` usava uma regex com backtracking aninhado:
   * 299 vírgulas seguidas de uma letra levavam segundos. Agora é uma varredura do fim.
   */
  const evil = ','.repeat(299) + 'a';

  it.each([
    ['sentence', () => sentence(evil), `${evil}.`],
    ['midSentence', () => midSentence(evil), evil],
    ['partyName', () => partyName(evil), evil],
  ] as const)('%s com 299 vírgulas + letra termina rápido', (_, run, expected) => {
    const startedAt = performance.now();
    for (let i = 0; i < 100; i++) expect(run()).toBe(expected);
    expect(performance.now() - startedAt).toBeLessThan(200);
  });
});
