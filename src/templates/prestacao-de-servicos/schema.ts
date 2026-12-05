import type { z } from 'zod';
import {
  cpfOrCnpjField,
  dateField,
  inGroup,
  integerField,
  moneyField,
  optional,
  selectField,
  textField,
  textareaField,
  type FormData,
} from '../../domain/validation/fields';

export const PAYMENT_SCHEDULES = [
  { value: 'unico', label: 'Valor total, em parcela única' },
  { value: 'mensal', label: 'Valor mensal' },
  { value: 'etapas', label: 'Valor total, pago por etapa concluída' },
] as const;

export type PaymentSchedule = (typeof PAYMENT_SCHEDULES)[number]['value'];

/**
 * Teto de linhas da descrição do serviço. Sem ele, 1.000 caracteres de "a" + quebra
 * de linha virariam 500 linhas (~12 páginas) e estourariam o teto de páginas do PDF.
 */
export const MAX_SERVICE_LINES = 20;

/**
 * Campos do contrato de prestação de serviços, na ordem do formulário.
 * PF ou PJ no mesmo campo (`cpfOrCnpjField`); sem endereço das partes (LGPD: o mínimo).
 * Os grupos (`inGroup`) são só as seções do formulário; não mudam o PDF.
 */
export const fields = [
  ...inGroup('Contratante (quem paga)', [
    textField({ name: 'clientName', label: 'Nome / Razão social do contratante', maxLength: 120 }),
    cpfOrCnpjField({ name: 'clientDocument', label: 'CPF ou CNPJ do contratante' }),
  ]),
  ...inGroup('Contratado (quem presta o serviço)', [
    textField({
      name: 'providerName',
      label: 'Nome / Razão social de quem presta o serviço',
      maxLength: 120,
    }),
    cpfOrCnpjField({ name: 'providerDocument', label: 'CPF ou CNPJ de quem presta o serviço' }),
  ]),
  ...inGroup('Serviço e prazo', [
    textareaField({
      name: 'serviceDescription',
      label: 'Serviços contratados',
      help: `Descreva o que será feito, com entregas e prazos, se houver. Até ${MAX_SERVICE_LINES} linhas.`,
      maxLength: 1000,
    }),
    // Até 48 meses: o Código Civil não permite prestação de serviço por mais de 4 anos (art. 598).
    integerField({ name: 'termMonths', label: 'Prazo do contrato (em meses)', min: 1, max: 48 }),
    dateField({
      name: 'startDate',
      label: 'Início do contrato',
      min: '2000-01-01',
      max: '2100-12-31',
    }),
  ]),
  ...inGroup('Pagamento', [
    selectField({
      name: 'paymentSchedule',
      label: 'Forma de pagamento',
      options: PAYMENT_SCHEDULES,
    }),
    moneyField({
      name: 'amount',
      label: 'Valor',
      help: 'No pagamento mensal, é o valor de cada mês; nas outras formas, é o valor total.',
    }),
    // Sem campos condicionais no formulário: cada forma de pagamento usa um destes, e o `check` cobra o certo.
    optional(
      integerField({
        name: 'dueDay',
        label: 'Dia do vencimento',
        help: 'Só no pagamento mensal: dia de cada mês em que o valor vence.',
        min: 1,
        max: 31,
      }),
    ),
    optional(
      dateField({
        name: 'dueDate',
        label: 'Data do vencimento',
        help: 'Só no pagamento em parcela única.',
        min: '2000-01-01',
        max: '2100-12-31',
      }),
    ),
    optional(
      textField({
        name: 'paymentTerms',
        label: 'Condições de pagamento',
        help: 'Obrigatório no pagamento por etapa (quanto e quando se paga em cada uma); opcional nas outras formas. Ex.: 50% na assinatura e 50% na entrega, por Pix.',
        maxLength: 300,
      }),
    ),
  ]),
  ...inGroup('Assinatura', [
    textField({
      name: 'city',
      label: 'Cidade da assinatura',
      help: 'Também é o foro do contrato: cidade onde mora uma das partes ou onde o serviço será prestado (CPC, art. 63).',
      maxLength: 60,
    }),
    dateField({
      name: 'signDate',
      label: 'Data da assinatura',
      min: '2000-01-01',
      max: '2100-12-31',
    }),
  ]),
] as const;

/** Campo que cada forma de pagamento exige: sem ele, o atraso não teria data de referência. */
const REQUIRED_BY_SCHEDULE = {
  mensal: 'dueDay',
  unico: 'dueDate',
  etapas: 'paymentTerms',
} as const satisfies Record<PaymentSchedule, string>;

/** "Obrigatório …" / "só vale …". */
const IN_SCHEDULE: Record<PaymentSchedule, string> = {
  unico: 'na parcela única',
  mensal: 'no pagamento mensal',
  etapas: 'no pagamento por etapa',
};

export function check(data: FormData<typeof fields>, ctx: z.RefinementCtx): void {
  if (data.serviceDescription.split('\n').length > MAX_SERVICE_LINES) {
    ctx.addIssue({
      code: 'custom',
      path: ['serviceDescription'],
      message: `Use no máximo ${MAX_SERVICE_LINES} linhas.`,
    });
  }
  const required = REQUIRED_BY_SCHEDULE[data.paymentSchedule];
  if (data[required] === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: [required],
      message: `Obrigatório ${IN_SCHEDULE[data.paymentSchedule]}.`,
    });
  }
  // O vencimento de outra forma de pagamento não entraria no texto: recusa em vez de
  // ignorar, para a pessoa não achar que ele vale. (As condições são livres em todas.)
  for (const [schedule, field] of [
    ['mensal', 'dueDay'],
    ['unico', 'dueDate'],
  ] as const) {
    if (data.paymentSchedule !== schedule && data[field] !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `Deixe em branco: só vale ${IN_SCHEDULE[schedule]}.`,
      });
    }
  }
}
