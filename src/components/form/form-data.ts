/**
 * Valores da tela (sempre texto) → `formData` que a API espera, campo a campo.
 * O schema do template valida o resultado; aqui só se converte o tipo.
 */
import type { FieldMeta } from '../../domain/validation/fields';
import { parseBrlToCents } from '../../domain/validation/br';

export type FormValues = Readonly<Record<string, string>>;

/**
 * - vazio (ou só espaços) → campo omitido: o schema responde "Campo obrigatório."
 *   ou aceita, se o campo for opcional;
 * - `money` → centavos; `integer` → número;
 * - valor que não converte vai como texto, para o schema dar a mensagem certa
 *   ("Valor inválido.", "Use um número inteiro.") em vez de "Campo obrigatório.";
 * - `date` já vem "AAAA-MM-DD" do `<input type="date">`;
 * - o resto (texto, CPF, CEP...) vai como digitado: o schema normaliza.
 */
export function toFormData(
  fields: readonly FieldMeta[],
  values: FormValues,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.name] ?? '';
    if (raw.trim() === '') continue;
    out[field.name] = convert(field, raw);
  }
  return out;
}

function convert(field: FieldMeta, raw: string): unknown {
  switch (field.kind) {
    case 'money':
      return parseBrlToCents(raw) ?? raw;
    case 'integer': {
      const trimmed = raw.trim();
      return /^-?\d{1,15}$/.test(trimmed) ? Number(trimmed) : raw;
    }
    default:
      return raw;
  }
}
