import {
  cpfOrCnpjField,
  dateField,
  inGroup,
  moneyField,
  optional,
  selectField,
  textField,
} from '../../domain/validation/fields';

export const PAYMENT_METHODS = [
  { value: 'pix', label: 'Pix' },
  { value: 'dinheiro', label: 'Dinheiro' },
  { value: 'transferencia', label: 'Transferência bancária' },
  { value: 'cartao', label: 'Cartão' },
  { value: 'boleto', label: 'Boleto' },
  { value: 'cheque', label: 'Cheque' },
] as const;

/** Rótulo de cada forma de pagamento: o tipo obriga a ter um para cada opção. */
export const PAYMENT_METHOD_LABELS = Object.fromEntries(
  PAYMENT_METHODS.map((m) => [m.value, m.label]),
) as Record<(typeof PAYMENT_METHODS)[number]['value'], string>;

/**
 * Campos do recibo, na ordem do formulário. Coleta o mínimo (LGPD): o documento
 * de quem paga é opcional; o de quem recebe é obrigatório porque é quem assina.
 * Textos curtos e sem textarea: o recibo sempre cabe em uma página.
 * Os grupos (`inGroup`) são só as seções do formulário; não mudam o PDF.
 */
export const fields = [
  ...inGroup('Quem pagou', [
    textField({ name: 'payerName', label: 'Nome de quem pagou', maxLength: 120 }),
    optional(cpfOrCnpjField({ name: 'payerDocument', label: 'CPF ou CNPJ de quem pagou' })),
  ]),
  ...inGroup('Quem recebeu', [
    textField({ name: 'receiverName', label: 'Nome de quem recebeu', maxLength: 120 }),
    cpfOrCnpjField({
      name: 'receiverDocument',
      label: 'CPF ou CNPJ de quem recebeu',
      help: 'Vai embaixo da assinatura.',
    }),
  ]),
  ...inGroup('Pagamento', [
    moneyField({ name: 'amount', label: 'Valor recebido' }),
    textField({
      name: 'description',
      label: 'Referente a',
      help: 'Sem artigo no começo: entra depois de "referente ao pagamento de". Ex.: aluguel de dezembro de 2026 do imóvel da Rua das Flores, 123.',
      maxLength: 300,
    }),
    selectField({ name: 'paymentMethod', label: 'Forma de pagamento', options: PAYMENT_METHODS }),
  ]),
  // A data do recibo não é a do pagamento: cidade e data ficam numa seção própria.
  ...inGroup('Assinatura', [
    textField({ name: 'city', label: 'Cidade', maxLength: 60 }),
    // Sem limite "até hoje": recibo de aluguel costuma ser preparado antes do pagamento.
    dateField({ name: 'date', label: 'Data do recibo', min: '2000-01-01', max: '2100-12-31' }),
  ]),
] as const;
