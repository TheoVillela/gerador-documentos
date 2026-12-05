/**
 * Valor de um campo do formulário para LEITURA ("Confira seus dados"), pelo tipo do campo.
 * Genérico: nenhum documento tem código próprio aqui; o que muda é só o `kind` do campo.
 * Recebe o valor JÁ validado pelo schema do template. Tipo inesperado é bug nosso: lança.
 */
import type { FieldMeta } from '../validation/fields';
import { formatBrl, formatCep, formatCnpj, formatCpf, formatCpfOrCnpj, formatDateLong } from './br';

/** Campo opcional deixado em branco. */
export const NOT_INFORMED = 'Não informado';

export function formatFieldValue(field: FieldMeta, value: unknown): string {
  if (value === undefined || value === null || value === '') return NOT_INFORMED;
  switch (field.kind) {
    case 'text':
    case 'textarea':
      // Como foi digitado (já normalizado). Quebras de linha do textarea ficam: a tela as mostra.
      return expectString(field, value);
    case 'cpf':
      return formatCpf(expectString(field, value));
    case 'cnpj':
      return formatCnpj(expectString(field, value));
    case 'cpfOrCnpj':
      return formatCpfOrCnpj(expectString(field, value));
    case 'cep':
      return formatCep(expectString(field, value));
    case 'money':
      return formatBrl(expectNumber(field, value));
    case 'date':
      return formatDateLong(expectString(field, value));
    case 'integer':
      return String(expectNumber(field, value));
    case 'select': {
      const selected = expectString(field, value);
      // Rótulo da opção ("Residencial"), não o valor interno ("residencial").
      const option = field.options.find((o) => o.value === selected);
      if (!option) throw new Error(`formatFieldValue ${field.name}: unknown option`);
      return option.label;
    }
  }
}

// As mensagens citam só o nome do campo, nunca o valor (o erro pode ir para o log).
function expectString(field: FieldMeta, value: unknown): string {
  if (typeof value !== 'string') throw new Error(`formatFieldValue ${field.name}: expected string`);
  return value;
}

function expectNumber(field: FieldMeta, value: unknown): number {
  if (typeof value !== 'number') throw new Error(`formatFieldValue ${field.name}: expected number`);
  return value;
}
