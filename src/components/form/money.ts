/**
 * Campo de dinheiro: a pessoa digita "1.234,56" (com ou sem "R$"); o formulário
 * manda centavos (inteiro) para a API, com o mesmo `parseBrlToCents` do servidor.
 */
import { formatBrl } from '../../domain/format/br';
import { parseBrlToCents } from '../../domain/validation/br';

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
