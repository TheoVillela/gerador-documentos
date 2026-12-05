import {
  cepField,
  cpfField,
  dateField,
  inGroup,
  optional,
  textField,
} from '../../domain/validation/fields';

/**
 * Campos da declaração de residência, na ordem do formulário. Só CPF (quem declara
 * residência é sempre uma pessoa física). Coleta o mínimo (LGPD): sem RG, estado
 * civil ou profissão. Os grupos (`inGroup`) são só as seções do formulário.
 */
export const fields = [
  ...inGroup('Quem declara', [
    textField({ name: 'declarantName', label: 'Nome completo de quem declara', maxLength: 120 }),
    cpfField({ name: 'declarantCpf', label: 'CPF de quem declara' }),
  ]),
  ...inGroup('Endereço e finalidade', [
    textField({
      name: 'address',
      label: 'Endereço onde mora',
      help: 'Rua, número, complemento, bairro, cidade e UF.',
      maxLength: 200,
    }),
    cepField({ name: 'cep', label: 'CEP' }),
    optional(
      textField({
        name: 'purpose',
        label: 'Finalidade',
        help: 'Opcional. Entra depois de "para fins de". Ex.: abertura de conta bancária.',
        maxLength: 150,
      }),
    ),
  ]),
  ...inGroup('Assinatura', [
    textField({ name: 'city', label: 'Cidade da assinatura', maxLength: 60 }),
    dateField({ name: 'date', label: 'Data da declaração', min: '2000-01-01', max: '2100-12-31' }),
  ]),
] as const;
