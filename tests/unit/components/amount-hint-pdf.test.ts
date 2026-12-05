/**
 * A dica "Por extenso no documento: …" embaixo do campo de dinheiro promete que
 * o PDF vai escrever exatamente aquilo. Estes testes geram o PDF final com o valor
 * digitado (pelo mesmo caminho do formulário: `toFormData`) e procuram a frase.
 * E o contrário: quando não há dica, o servidor também recusa o valor.
 */
import { describe, expect, it } from 'vitest';
import { amountInWordsHint } from '../../../src/components/form/money';
import { toFormData } from '../../../src/components/form/form-data';
import type { FieldMeta } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';
import { readPdf } from '../helpers/pdf-reader';
import { CNPJ_NUMERIC, CPF_A, CPF_B, CREATED_AT, readableText } from '../helpers/template-pdf';
import { PDF_TEST_TIMEOUT_MS } from '../helpers/timeouts';

type MoneyMeta = Extract<FieldMeta, { kind: 'money' }>;

const PREFIX = 'Por extenso no documento: ';

/* Dados fictícios (CPF/CNPJ com dígito válido, sem relação com pessoas reais). */
const documents = [
  {
    id: 'recibo',
    money: 'amount',
    base: {
      payerName: 'Fulano de Tal Exemplo',
      payerDocument: CPF_A,
      receiverName: 'Beltrana Exemplo da Silva',
      receiverDocument: CPF_B,
      description: 'aluguel de dezembro de 2026',
      paymentMethod: 'pix',
      city: 'São Paulo',
      date: '2026-12-03',
    },
  },
  {
    id: 'contrato-de-aluguel',
    money: 'rentAmount',
    // Fiador: sem caução, o único valor por extenso no texto é o do aluguel.
    base: {
      landlordName: 'Fulano de Tal Exemplo',
      landlordDocument: CPF_A,
      landlordAddress: 'Rua das Acácias, 45, Centro, Campinas/SP',
      tenantName: 'Empresa Exemplo Ltda',
      tenantDocument: CNPJ_NUMERIC,
      propertyAddress: 'Rua das Flores, 123, Jardim Exemplo, São Paulo/SP',
      propertyCep: '01310-100',
      purpose: 'residencial',
      termMonths: 30,
      startDate: '2027-01-01',
      dueDay: 10,
      adjustmentIndex: 'igpm',
      guarantee: 'fiador',
      penaltyRents: 3,
      city: 'São Paulo',
      signDate: '2026-12-20',
    },
  },
  {
    id: 'prestacao-de-servicos',
    money: 'amount',
    base: {
      clientName: 'Fulano de Tal Exemplo',
      clientDocument: CPF_A,
      providerName: 'Beltrana Exemplo da Silva',
      providerDocument: CPF_B,
      serviceDescription: 'Manutenção elétrica preventiva.',
      termMonths: 6,
      startDate: '2027-01-04',
      paymentSchedule: 'mensal',
      dueDay: 5,
      city: 'Belo Horizonte',
      signDate: '2026-12-20',
    },
  },
] as const;

function setupDoc(doc: (typeof documents)[number]) {
  const template = templates.latest(doc.id);
  if (!template) throw new Error(`template não registrado: ${doc.id}`);
  const meta = template.fields.find((f) => f.name === doc.money)?.meta;
  if (meta?.kind !== 'money') throw new Error(`${doc.id}.${doc.money} não é dinheiro`);
  const field: MoneyMeta = meta;
  const schema = template.fields.find((f) => f.name === doc.money)?.schema;
  if (!schema) throw new Error('sem schema');
  /** O que o formulário manda para a API quando a pessoa digita `typed` no campo. */
  const sent = (typed: string) => toFormData([field], { [doc.money]: typed })[doc.money];
  return { template, field, schema, sent };
}

/** Valores digitados como a pessoa digitaria (com e sem "R$", milhar, vírgula). */
const TYPED = [
  '0,01', // centavo sozinho, singular
  '0,99', // só centavos
  '1', // um real, sem vírgula
  '1,00',
  'R$ 1,01', // um real e um centavo
  '2,50',
  '1.000', // milhar
  '1.000,01',
  '21.001,10',
  '100.100,00',
  '1.000.000,00', // "um milhão de reais"
  '2.000.000,01',
  '9.477.477,77', // o mais longo por extenso dentro do teto
  '10.000.000,00', // o teto
];

/** Fora dos limites ou mal formado: sem dica. */
const NO_HINT = [
  '',
  '   ',
  '0',
  '0,00',
  '10.000.000,01',
  '99.999.999',
  '1,234',
  '1,2,3',
  'abc',
  '-1',
];

describe.each(documents)('$id: dica de extenso × PDF', { timeout: PDF_TEST_TIMEOUT_MS }, (doc) => {
  const { template, field, schema, sent } = setupDoc(doc);

  it.each(TYPED)('%j: o PDF final escreve o mesmo extenso da dica', async (typed) => {
    const hint = amountInWordsHint(field, typed);
    expect(hint).not.toBeNull();
    expect(hint?.startsWith(PREFIX)).toBe(true);
    const words = hint?.slice(PREFIX.length) ?? '';

    const pdf = await template.generate(
      { ...doc.base, [doc.money]: sent(typed) },
      { preview: false, createdAt: CREATED_AT },
    );
    const text = readableText((await readPdf(pdf)).pages);

    expect(text).toContain(`(${words})`);
  });

  it.each(NO_HINT)('%j: sem dica, e o servidor também recusa o valor', (typed) => {
    expect(amountInWordsHint(field, typed)).toBeNull();
    expect(schema.safeParse(sent(typed)).success).toBe(false);
  });

  it('propriedade: há dica se e só se o servidor aceita o valor digitado', () => {
    // Centavos espalhados pela faixa inteira (determinístico) + as bordas.
    const cents = [0, 1, 99, 100, 101, field.maxCents - 1, field.maxCents, field.maxCents + 1];
    for (let x = 7; cents.length < 400; x = (x * 48_271) % 2_147_483_647) {
      cents.push(x % (field.maxCents + 2));
    }
    for (const c of cents) {
      const typed = `${Math.floor(c / 100).toLocaleString('pt-BR')},${String(c % 100).padStart(2, '0')}`;
      const hasHint = amountInWordsHint(field, typed) !== null;

      expect(hasHint, typed).toBe(schema.safeParse(sent(typed)).success);
    }
  });
});
