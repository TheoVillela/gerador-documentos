import type { z } from 'zod';
import {
  cepField,
  cpfOrCnpjField,
  dateField,
  inGroup,
  integerField,
  moneyField,
  optional,
  selectField,
  textField,
  type FormData,
} from '../../domain/validation/fields';

export const PURPOSES = [
  { value: 'residencial', label: 'Residencial' },
  { value: 'comercial', label: 'Comercial (não residencial)' },
] as const;

export const ADJUSTMENT_INDEXES = [
  { value: 'igpm', label: 'IGP-M (FGV)' },
  { value: 'ipca', label: 'IPCA (IBGE)' },
  { value: 'inpc', label: 'INPC (IBGE)' },
] as const;

/** Modalidades do art. 37 da Lei 8.245/1991 (cessão fiduciária de quotas fica de fora). */
export const GUARANTEES = [
  { value: 'caucao', label: 'Caução em dinheiro (até 3 aluguéis)' },
  { value: 'fiador', label: 'Fiador' },
  { value: 'seguro-fianca', label: 'Seguro-fiança' },
  { value: 'sem-garantia', label: 'Sem garantia' },
] as const;

export type Purpose = (typeof PURPOSES)[number]['value'];
export type AdjustmentIndex = (typeof ADJUSTMENT_INDEXES)[number]['value'];
export type Guarantee = (typeof GUARANTEES)[number]['value'];

const ADDRESS_HELP = 'Rua, número, complemento, bairro, cidade e UF.';

/**
 * Campos do contrato de aluguel, na ordem do formulário. PF ou PJ no mesmo campo
 * (`cpfOrCnpjField`), sem campos condicionais no formulário: o único campo que
 * depende da garantia (quantos aluguéis de caução) é cobrado pelo `check`.
 * O endereço do locatário não é pedido (LGPD: o mínimo): nome e CPF/CNPJ já o
 * identificam, e na locação comercial o imóvel alugado não é onde ele mora.
 * Os grupos (`inGroup`) são só as seções do formulário; não mudam o PDF.
 */
export const fields = [
  ...inGroup('Locador (dono do imóvel)', [
    textField({ name: 'landlordName', label: 'Nome / Razão social do locador', maxLength: 120 }),
    cpfOrCnpjField({ name: 'landlordDocument', label: 'CPF ou CNPJ do locador' }),
    textField({
      name: 'landlordAddress',
      label: 'Endereço do locador',
      help: ADDRESS_HELP,
      maxLength: 200,
    }),
  ]),
  ...inGroup('Locatário (inquilino)', [
    textField({ name: 'tenantName', label: 'Nome / Razão social do locatário', maxLength: 120 }),
    cpfOrCnpjField({ name: 'tenantDocument', label: 'CPF ou CNPJ do locatário' }),
  ]),
  ...inGroup('Imóvel', [
    textField({
      name: 'propertyAddress',
      label: 'Endereço do imóvel alugado',
      help: ADDRESS_HELP,
      maxLength: 200,
    }),
    cepField({ name: 'propertyCep', label: 'CEP do imóvel' }),
    selectField({ name: 'purpose', label: 'Finalidade da locação', options: PURPOSES }),
  ]),
  ...inGroup('Prazo e aluguel', [
    // Até 119 meses: locação de 10 anos ou mais exige a vênia conjugal (art. 3º da Lei 8.245/1991).
    integerField({
      name: 'termMonths',
      label: 'Prazo da locação (em meses)',
      help: 'Residencial com menos de 30 meses: ao fim do prazo, o locador só retoma o imóvel nos casos da lei (arts. 46 e 47 da Lei do Inquilinato).',
      min: 1,
      max: 119,
    }),
    dateField({
      name: 'startDate',
      label: 'Início da locação',
      min: '2000-01-01',
      max: '2100-12-31',
    }),
    moneyField({ name: 'rentAmount', label: 'Valor do aluguel mensal' }),
    integerField({
      name: 'dueDay',
      label: 'Dia do vencimento do aluguel',
      help: 'Com garantia, paga-se o mês já vencido; sem garantia, o mês que começa (art. 42 da Lei do Inquilinato).',
      min: 1,
      max: 31,
    }),
    selectField({
      name: 'adjustmentIndex',
      label: 'Índice de reajuste anual',
      options: ADJUSTMENT_INDEXES,
    }),
  ]),
  ...inGroup('Garantia e multa', [
    selectField({ name: 'guarantee', label: 'Garantia', options: GUARANTEES }),
    optional(
      integerField({
        name: 'depositRents',
        label: 'Caução: quantos aluguéis',
        help: 'Só na garantia por caução. De 1 a 3 aluguéis (art. 38 da Lei do Inquilinato).',
        min: 1,
        max: 3,
      }),
    ),
    integerField({
      name: 'penaltyRents',
      label: 'Multa por devolução antecipada (em aluguéis)',
      help: 'De 0 a 3 aluguéis, cobrada de forma proporcional ao tempo que faltar (art. 4º da Lei do Inquilinato). Use 0 para não ter multa.',
      min: 0,
      max: 3,
    }),
  ]),
  ...inGroup('Assinatura', [
    textField({ name: 'city', label: 'Cidade da assinatura', maxLength: 60 }),
    dateField({
      name: 'signDate',
      label: 'Data da assinatura',
      min: '2000-01-01',
      max: '2100-12-31',
    }),
  ]),
] as const;

export function check(data: FormData<typeof fields>, ctx: z.RefinementCtx): void {
  if (data.guarantee === 'caucao' && data.depositRents === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['depositRents'],
      message: 'Obrigatório na garantia por caução.',
    });
  }
  // Fora da caução o valor não entraria no texto: recusa em vez de ignorar, para a pessoa não achar que ele vale.
  if (data.guarantee !== 'caucao' && data.depositRents !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['depositRents'],
      message: 'Deixe em branco: só vale na garantia por caução.',
    });
  }
}
