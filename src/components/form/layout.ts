/** Decisões de apresentação do formulário que não dependem do DOM (testáveis). */
import type { FieldMeta } from '../../domain/validation/fields';

type SelectMeta = Extract<FieldMeta, { kind: 'select' }>;

const SEGMENTED_MAX_OPTIONS = 3;
const SEGMENTED_MAX_LABEL = 14;

/** Até 3 opções curtas viram botões lado a lado (um toque); o resto, `<select>`. */
export function isSegmented(field: SelectMeta): boolean {
  return (
    field.options.length <= SEGMENTED_MAX_OPTIONS &&
    field.options.every((o) => o.label.length <= SEGMENTED_MAX_LABEL)
  );
}

/** Teclado do celular adequado ao campo. */
export function inputModeFor(field: FieldMeta): 'numeric' | 'decimal' | 'text' {
  switch (field.kind) {
    case 'cpf':
    case 'cep':
    case 'integer':
      return 'numeric';
    case 'money':
      return 'decimal';
    // CNPJ pode ter letras (alfanumérico): teclado completo.
    default:
      return 'text';
  }
}

/** Exemplo dentro do campo vazio (só formato; nunca um dado que pareça real). */
export function placeholderFor(field: FieldMeta): string | undefined {
  switch (field.kind) {
    case 'cpf':
    case 'cnpj':
    case 'cep':
      return field.mask.replace(/[0A]/g, '0');
    case 'cpfOrCnpj':
      return '000.000.000-00';
    case 'money':
      return '0,00';
    default:
      return undefined;
  }
}

/** `id` do elemento do campo no HTML (o nome do campo já é um identificador seguro). */
export const fieldId = (name: string) => `campo-${name}`;
