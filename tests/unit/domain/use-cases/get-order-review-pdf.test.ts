/**
 * "Confira seus dados" x PDF final: para dinheiro, documento (CPF, CNPJ, CEP) e data, o
 * texto que a tela mostra é o MESMO que o PDF imprime. Se alguém trocar o formatador de
 * um lado só (ex.: data "03/12/2026" na tela e "3 de dezembro de 2026" no PDF), a pessoa
 * conferiria um dado que não é o do documento.
 *
 * Gera o PDF final (sem marca d'água) com os mesmos dados e procura cada valor formatado
 * no texto do documento. Dados fictícios: CPF/CNPJ com dígito válido.
 */
import { describe, expect, it } from 'vitest';
import { NOT_INFORMED } from '../../../../src/domain/format/field-value';
import { buildReviewSections } from '../../../../src/domain/use-cases/get-order-review';
import type { FieldKind } from '../../../../src/domain/validation/fields';
import { templates } from '../../../../src/templates';
import { readPdf } from '../../helpers/pdf-reader';
import { CREATED_AT, readableText } from '../../helpers/template-pdf';
import { PDF_TEST_TIMEOUT_MS } from '../../helpers/timeouts';

/** Tipos cuja formatação o PDF também faz (o resto é texto livre ou rótulo de opção). */
const FORMATTED_KINDS: readonly FieldKind[] = ['money', 'date', 'cpf', 'cnpj', 'cpfOrCnpj', 'cep'];

const CASES: [string, string, Record<string, unknown>][] = [
  [
    'recibo',
    'CPF e CNPJ alfanumérico, valor no teto, data dia 1º',
    {
      payerName: 'Fulano de Tal Exemplo',
      payerDocument: '52998224725',
      receiverName: 'Beltrana Exemplo da Silva',
      receiverDocument: '12ABC34501DE35',
      amount: 1_000_000_000,
      description: 'aluguel de dezembro de 2026',
      paymentMethod: 'pix',
      city: 'São Paulo',
      date: '2027-01-01',
    },
  ],
  [
    'recibo',
    'sem documento de quem pagou, 1 centavo, data na borda de cima',
    {
      payerName: 'Fulano de Tal Exemplo',
      receiverName: 'Beltrana Exemplo da Silva',
      receiverDocument: '11144477735',
      amount: 1,
      description: 'serviço de jardinagem',
      paymentMethod: 'dinheiro',
      city: 'Recife',
      date: '2100-12-31',
    },
  ],
  [
    'contrato-de-aluguel',
    'CPF x CNPJ numérico, CEP, caução, datas',
    {
      landlordName: 'Fulano de Tal Exemplo',
      landlordDocument: '52998224725',
      landlordAddress: 'Rua das Acácias, 45, Centro, Campinas/SP',
      tenantName: 'Empresa Exemplo Ltda',
      tenantDocument: '11222333000181',
      propertyAddress: 'Rua das Flores, 123, apto 12, São Paulo/SP',
      propertyCep: '01310100',
      purpose: 'residencial',
      termMonths: 30,
      startDate: '2000-01-01',
      rentAmount: 250_000,
      dueDay: 10,
      adjustmentIndex: 'igpm',
      guarantee: 'caucao',
      depositRents: 2,
      penaltyRents: 0,
      city: 'São Paulo',
      signDate: '2026-12-20',
    },
  ],
  [
    'contrato-de-aluguel',
    'CNPJ alfanumérico nas duas partes, aluguel de 1 centavo',
    {
      landlordName: 'Imobiliária Exemplo S.A.',
      landlordDocument: '12ABC34501DE35',
      landlordAddress: 'Av. Inventada, 1000, Centro, Curitiba/PR',
      tenantName: 'Loja Exemplo Ltda',
      tenantDocument: 'AB123456000110',
      propertyAddress: 'Rua Imaginária, 7, sala 3, Curitiba/PR',
      propertyCep: '80010000',
      purpose: 'comercial',
      termMonths: 119,
      startDate: '2027-02-28',
      rentAmount: 1,
      dueDay: 31,
      adjustmentIndex: 'ipca',
      guarantee: 'fiador',
      penaltyRents: 3,
      city: 'Curitiba',
      signDate: '2027-02-01',
    },
  ],
  [
    'declaracao-de-residencia',
    'CPF, CEP, data',
    {
      declarantName: 'Fulano de Tal Exemplo',
      declarantCpf: '39053344705',
      address: 'Rua das Flores, 123, apto 12, São Paulo/SP',
      cep: '01310100',
      city: 'São Paulo',
      date: '2026-12-03',
    },
  ],
  [
    'prestacao-de-servicos',
    'parcela única: vencimento por extenso, valor no teto',
    {
      clientName: 'Fulano de Tal Exemplo',
      clientDocument: '52998224725',
      providerName: 'Prestadora Exemplo Ltda',
      providerDocument: '12ABC34501DE35',
      serviceDescription: 'Manutenção elétrica.\nTroca de disjuntores.',
      termMonths: 6,
      startDate: '2027-01-04',
      paymentSchedule: 'unico',
      amount: 1_000_000_000,
      dueDate: '2027-03-01',
      city: 'Belo Horizonte',
      signDate: '2026-12-20',
    },
  ],
  [
    'prestacao-de-servicos',
    'mensal: 1 centavo, CPF nas duas partes',
    {
      clientName: 'Fulano de Tal Exemplo',
      clientDocument: '52998224725',
      providerName: 'Beltrana Exemplo da Silva',
      providerDocument: '11144477735',
      serviceDescription: 'Aulas de violão.',
      termMonths: 12,
      startDate: '2027-01-04',
      paymentSchedule: 'mensal',
      amount: 1,
      dueDay: 5,
      city: 'Salvador',
      signDate: '2026-12-20',
    },
  ],
];

describe(
  'Confira seus dados x PDF final: os mesmos textos',
  { timeout: PDF_TEST_TIMEOUT_MS },
  () => {
    it.each(CASES)(
      '%s (%s): dinheiro, documento e data aparecem no PDF como na tela',
      async (id, _, values) => {
        const template = templates.get(id, 1);
        if (!template) throw new Error(`sem template ${id}`);
        const fields = template.fields.map((f) => f.meta);

        const items = buildReviewSections(fields, values).flatMap((s) => s.items);
        const bytes = await template.generate(values, { preview: false, createdAt: CREATED_AT });
        const text = readableText((await readPdf(bytes)).pages);

        const checked = fields
          .map((field, i) => ({ field, value: items[i]?.value ?? '' }))
          .filter(
            ({ field, value }) => FORMATTED_KINDS.includes(field.kind) && value !== NOT_INFORMED,
          );
        expect(checked.length).toBeGreaterThan(0);
        const missing = checked
          .filter(({ value }) => !text.includes(value))
          .map(({ field, value }) => `${field.name}: "${value}"`);
        expect(missing).toEqual([]);
      },
    );
  },
);
