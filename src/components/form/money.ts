/**
 * Campo de dinheiro: a pessoa digita "1.234,56" (com ou sem "R$"); o formulário
 * manda centavos (inteiro) para a API, com o mesmo `parseBrlToCents` do servidor.
 */
import { amountInWords } from '../../domain/format/amount-in-words';
import { formatBrl } from '../../domain/format/br';
import { parseBrlToCents } from '../../domain/validation/br';
import type { FieldMeta } from '../../domain/validation/fields';

type MoneyMeta = Extract<FieldMeta, { kind: 'money' }>;

/** Bem acima de R$ 10.000.000,00 formatado; corta colagem gigante sem afetar valor real. */
const MAX_INPUT_LENGTH = 20;

/** Durante a digitação: só dígitos, ponto e vírgula. */
export function sanitizeMoneyInput(value: string): string {
  return value.replace(/[^\d.,]/g, '').slice(0, MAX_INPUT_LENGTH);
}

/** 123456 → "1.234,56" (sem "R$": o prefixo fica fora do campo). */
export function centsToMoneyInput(cents: number): string {
  return formatBrl(cents).replace(/^R\$\s/, '');
}

/** Ao sair do campo: reescreve no formato padrão se o valor for válido; senão, deixa como está. */
export function formatMoneyOnBlur(value: string): string {
  const cents = parseBrlToCents(value);
  return cents === null ? value : centsToMoneyInput(cents);
}

/**
 * Dica abaixo do campo: o valor por extenso com o MESMO `amountInWords` do PDF, então
 * o que a pessoa lê é o que sai no documento. Sem dica (`null`) quando o valor não
 * entraria no documento: vazio, mal formado ou fora dos limites do campo (o zero
 * fica de fora pelo mínimo padrão de 1 centavo; um campo que aceite zero mostra
 * "zero reais", que é o que o PDF escreveria).
 */
export function amountInWordsHint(field: MoneyMeta, value: string): string | null {
  const cents = parseBrlToCents(value);
  if (cents === null || cents < field.minCents || cents > field.maxCents) return null;
  return `Por extenso no documento: ${amountInWords(cents)}`;
}
