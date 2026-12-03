/**
 * Pontuação de texto digitado pela pessoa e pequenas expressões repetidas nos
 * documentos. Tudo aqui roda em tempo linear: o texto vem do formulário, e uma
 * regex com backtracking aninhado viraria um jeito barato de gastar a CPU do Worker.
 */

/** Início da sequência final de caracteres que passam em `isTrailing` (linear, sem regex). */
function trailingRunStart(text: string, isTrailing: (char: string) => boolean): number {
  let start = text.length;
  while (start > 0 && isTrailing(text.charAt(start - 1))) start--;
  return start;
}

const isSpaceOrPunctuation = (c: string) => /[\s.,;:]/.test(c);
const isSpaceOrPausePunctuation = (c: string) => /[\s,;:]/.test(c);
const isSpaceOrAnyPunctuation = (c: string) => /[\s.,;:!?]/.test(c);

/** Fecha a frase sem duplicar a pontuação que a pessoa já digitou. */
export function sentence(text: string): string {
  // Final com vírgula, ponto e vírgula ou dois-pontos vira ponto ("por Pix;" → "por Pix.");
  // só ponto (ex.: "depois...") fica como está.
  const start = trailingRunStart(text, isSpaceOrPunctuation);
  const trimmed = /[,;:]/.test(text.slice(start)) ? text.slice(0, start) : text;
  return /[.!?]["”’)]?$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Tira a pontuação final de um trecho que entra no meio da frase (ex.: endereço). */
export function midSentence(text: string): string {
  return text.slice(0, trailingRunStart(text, isSpaceOrAnyPunctuation));
}

/**
 * Nome de uma parte, pronto para vir antes de uma vírgula ("Fulano, inscrito...").
 * Tira vírgula, ponto e vírgula e dois-pontos finais, mas mantém o ponto de
 * "Ltda." e "S.A.".
 */
export function partyName(name: string): string {
  return name.slice(0, trailingRunStart(name, isSpaceOrPausePunctuation));
}

export const months = (n: number) => (n === 1 ? '1 mês' : `${n} meses`);

/** Dia 29, 30 ou 31 não existe em todo mês: diz o que acontece nesses meses. */
export const lastDayNote = (day: number) =>
  day > 28 ? ' (ou no último dia do mês, se o mês não tiver esse dia)' : '';
