/**
 * "Corrigir dados": ida e volta completa. Os `values` que a API devolve (dados gravados,
 * já normalizados) viram os textos do formulário (`toFormValues`), voltam a ser o corpo
 * do pedido (`toFormData`) e passam no schema DO SERVIDOR (o do registro, não o do
 * navegador). O resultado tem de ser exatamente o mesmo `values`: qualquer diferença
 * quer dizer que "Corrigir dados" preencheu o formulário com outro dado.
 *
 * Também cobre o caminho real do navegador: `saveHandoff` → JSON no sessionStorage →
 * `takeHandoff` (o JSON perde `undefined`, por exemplo).
 *
 * Dados fictícios: CPF/CNPJ com dígito válido, sem relação com pessoas reais.
 */
import { describe, expect, it } from 'vitest';
import { toFormData } from '../../../src/components/form/form-data';
import {
  saveHandoff,
  takeHandoff,
  toFormValues,
  type HandoffStorage,
} from '../../../src/components/form/handoff';
import { maskCpfOrCnpj } from '../../../src/components/form/mask';
import { loadClientSchema } from '../../../src/components/form/schemas';
import { isValidCnpj } from '../../../src/domain/validation/br';
import { templates } from '../../../src/templates';

/** Relógio fixo dos testes (ms). */
const NOW = Date.parse('2026-12-05T12:00:00.000Z');

class FakeStorage implements HandoffStorage {
  readonly items = new Map<string, string>();
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
}

/* Documentos fictícios (já normalizados, como o servidor grava). */
const CPF_A = '52998224725';
const CPF_B = '11144477735';
const CPF_C = '39053344705';
const CNPJ_NUM = '11222333000181';
const CNPJ_ALFA = '12ABC34501DE35';
/** Começa com letras que a máscara poderia confundir com pontuação ou rótulo. */
const CNPJ_ALFA_LETRAS = 'AB123456000110';

/** Teto padrão do campo de dinheiro (R$ 10.000.000,00) e o mínimo (1 centavo). */
const MONEY_MAX = 1_000_000_000;
const MONEY_MIN = 1;

/** Texto com tudo o que a allowlist aceita e costuma dar problema em ida e volta. */
const SPECIAL = 'Ação “citada” & ‘outra’ — nº 1º ª § 50% (a/b) \\ #@*+=_ Œuvre Š';

/** O maior texto de uma linha aceito em cada tamanho. */
const longText = (max: number) => 'Ç'.repeat(max);

/** Descrição com várias linhas, linha vazia no meio e caracteres especiais. */
const MULTILINE = [
  'Manutenção elétrica “preventiva”:',
  '',
  '- troca de disjuntores (2x);',
  '- revisão do quadro — 100% do imóvel.',
  'Entrega até 31/12; garantia de 90 dias.',
].join('\n');

/** 20 linhas (o teto do `check`), cada uma com conteúdo. */
const TWENTY_LINES = Array.from({ length: 20 }, (_, i) => `Linha ${i + 1}: item ç`).join('\n');

const RECIBO = {
  payerName: 'Fulano de Tal Exemplo',
  payerDocument: CPF_A,
  receiverName: 'Beltrana Exemplo da Silva',
  receiverDocument: CPF_B,
  amount: 150_000,
  description: 'aluguel de dezembro de 2026',
  paymentMethod: 'pix',
  city: 'São Paulo',
  date: '2026-12-03',
};

const ALUGUEL = {
  landlordName: 'Fulano de Tal Exemplo',
  landlordDocument: CPF_A,
  landlordAddress: 'Rua das Acácias, 45, Centro, Campinas/SP',
  tenantName: 'Empresa Exemplo Ltda',
  tenantDocument: CNPJ_NUM,
  propertyAddress: 'Rua das Flores, 123, apto 12, São Paulo/SP',
  propertyCep: '01310100',
  purpose: 'residencial',
  termMonths: 30,
  startDate: '2027-01-01',
  rentAmount: 250_000,
  dueDay: 10,
  adjustmentIndex: 'igpm',
  guarantee: 'caucao',
  depositRents: 2,
  penaltyRents: 0,
  city: 'São Paulo',
  signDate: '2026-12-20',
};

const DECLARACAO = {
  declarantName: 'Fulano de Tal Exemplo',
  declarantCpf: CPF_A,
  address: 'Rua das Flores, 123, apto 12, São Paulo/SP',
  cep: '01310100',
  purpose: 'abertura de conta bancária',
  city: 'São Paulo',
  date: '2026-12-03',
};

const PRESTACAO = {
  clientName: 'Fulano de Tal Exemplo',
  clientDocument: CPF_A,
  providerName: 'Beltrana Exemplo da Silva',
  providerDocument: CPF_B,
  serviceDescription: MULTILINE,
  termMonths: 6,
  startDate: '2027-01-04',
  paymentSchedule: 'mensal',
  amount: 180_000,
  dueDay: 5,
  city: 'Belo Horizonte',
  signDate: '2026-12-20',
};

/** Sem a chave (opcional vazio é gravado sem a chave, não com `undefined`). */
function without<T extends Record<string, unknown>>(data: T, ...keys: string[]) {
  return Object.fromEntries(Object.entries(data).filter(([k]) => !keys.includes(k)));
}

const CASES: [string, string, Record<string, unknown>][] = [
  // ---------- recibo ----------
  ['recibo', 'caminho feliz (CPF nos dois lados)', RECIBO],
  ['recibo', 'opcional vazio (sem documento de quem pagou)', without(RECIBO, 'payerDocument')],
  ['recibo', 'CNPJ alfanumérico de quem recebeu', { ...RECIBO, receiverDocument: CNPJ_ALFA }],
  [
    'recibo',
    'CNPJ alfanumérico com letras no começo',
    { ...RECIBO, payerDocument: CNPJ_ALFA_LETRAS },
  ],
  ['recibo', 'CNPJ numérico de quem pagou', { ...RECIBO, payerDocument: CNPJ_NUM }],
  ['recibo', 'dinheiro no teto (R$ 10.000.000,00)', { ...RECIBO, amount: MONEY_MAX }],
  ['recibo', 'dinheiro de 1 centavo', { ...RECIBO, amount: MONEY_MIN }],
  ['recibo', 'dinheiro com centavos quebrados (R$ 9,99)', { ...RECIBO, amount: 999 }],
  ['recibo', 'dinheiro de R$ 1.000,00 (separador de milhar)', { ...RECIBO, amount: 100_000 }],
  ['recibo', 'data na borda de baixo (2000-01-01)', { ...RECIBO, date: '2000-01-01' }],
  ['recibo', 'data na borda de cima (2100-12-31)', { ...RECIBO, date: '2100-12-31' }],
  ['recibo', 'data em 29 de fevereiro de ano bissexto', { ...RECIBO, date: '2028-02-29' }],
  ['recibo', 'texto com caracteres especiais permitidos', { ...RECIBO, description: SPECIAL }],
  ['recibo', 'nome no tamanho máximo (120, com acento)', { ...RECIBO, payerName: longText(120) }],
  ['recibo', 'cidade de 1 caractere', { ...RECIBO, city: 'X' }],
  ...(['dinheiro', 'transferencia', 'cartao', 'boleto', 'cheque'] as const).map(
    (m): [string, string, Record<string, unknown>] => [
      'recibo',
      `forma de pagamento ${m}`,
      { ...RECIBO, paymentMethod: m },
    ],
  ),

  // ---------- contrato de aluguel ----------
  ['contrato-de-aluguel', 'caução com 2 aluguéis, multa 0', ALUGUEL],
  [
    'contrato-de-aluguel',
    'fiador (sem caução: opcional vazio), comercial, IPCA',
    {
      ...without(ALUGUEL, 'depositRents'),
      guarantee: 'fiador',
      purpose: 'comercial',
      adjustmentIndex: 'ipca',
    },
  ],
  [
    'contrato-de-aluguel',
    'inteiros nas bordas (1 mês, dia 31, multa 3, caução 3)',
    { ...ALUGUEL, termMonths: 1, dueDay: 31, penaltyRents: 3, depositRents: 3 },
  ],
  [
    'contrato-de-aluguel',
    'inteiros no outro extremo (119 meses, dia 1, caução 1)',
    { ...ALUGUEL, termMonths: 119, dueDay: 1, depositRents: 1 },
  ],
  [
    'contrato-de-aluguel',
    'CNPJ alfanumérico do locador e do locatário',
    { ...ALUGUEL, landlordDocument: CNPJ_ALFA, tenantDocument: CNPJ_ALFA_LETRAS },
  ],
  ['contrato-de-aluguel', 'aluguel no teto', { ...ALUGUEL, rentAmount: MONEY_MAX }],
  ['contrato-de-aluguel', 'aluguel de 1 centavo', { ...ALUGUEL, rentAmount: MONEY_MIN }],
  ['contrato-de-aluguel', 'CEP só com zeros', { ...ALUGUEL, propertyCep: '00000000' }],
  [
    'contrato-de-aluguel',
    'endereço no tamanho máximo (200)',
    { ...ALUGUEL, landlordAddress: longText(200) },
  ],
  [
    'contrato-de-aluguel',
    'datas nas bordas',
    { ...ALUGUEL, startDate: '2000-01-01', signDate: '2100-12-31' },
  ],
  [
    'contrato-de-aluguel',
    'seguro-fiança, INPC, sem garantia de caução',
    { ...without(ALUGUEL, 'depositRents'), guarantee: 'seguro-fianca', adjustmentIndex: 'inpc' },
  ],
  [
    'contrato-de-aluguel',
    'sem garantia',
    { ...without(ALUGUEL, 'depositRents'), guarantee: 'sem-garantia' },
  ],

  // ---------- declaração de residência ----------
  ['declaracao-de-residencia', 'caminho feliz', DECLARACAO],
  ['declaracao-de-residencia', 'finalidade vazia (opcional)', without(DECLARACAO, 'purpose')],
  ['declaracao-de-residencia', 'outro CPF', { ...DECLARACAO, declarantCpf: CPF_C }],
  [
    'declaracao-de-residencia',
    'CPF que começa com zero',
    { ...DECLARACAO, declarantCpf: '01234567890' },
  ],
  [
    'declaracao-de-residencia',
    'finalidade no tamanho máximo (150) e caracteres especiais',
    { ...DECLARACAO, purpose: longText(150 - SPECIAL.length) + SPECIAL },
  ],
  ['declaracao-de-residencia', 'data na borda', { ...DECLARACAO, date: '2000-01-01' }],

  // ---------- prestação de serviços ----------
  ['prestacao-de-servicos', 'mensal, textarea com várias linhas e linha vazia', PRESTACAO],
  [
    'prestacao-de-servicos',
    'parcela única (dueDate), sem dueDay',
    { ...without(PRESTACAO, 'dueDay'), paymentSchedule: 'unico', dueDate: '2100-12-31' },
  ],
  [
    'prestacao-de-servicos',
    'por etapa (condições obrigatórias), sem vencimentos',
    {
      ...without(PRESTACAO, 'dueDay'),
      paymentSchedule: 'etapas',
      paymentTerms: '50% na assinatura e 50% na entrega, por Pix.',
    },
  ],
  [
    'prestacao-de-servicos',
    'mensal com condições opcionais preenchidas',
    { ...PRESTACAO, paymentTerms: SPECIAL },
  ],
  [
    'prestacao-de-servicos',
    'textarea com 20 linhas (o teto)',
    { ...PRESTACAO, serviceDescription: TWENTY_LINES },
  ],
  [
    'prestacao-de-servicos',
    'textarea no tamanho máximo (1000) numa linha só',
    { ...PRESTACAO, serviceDescription: longText(1000) },
  ],
  [
    'prestacao-de-servicos',
    'CNPJ alfanumérico nas duas partes',
    { ...PRESTACAO, clientDocument: CNPJ_ALFA, providerDocument: CNPJ_ALFA_LETRAS },
  ],
  [
    'prestacao-de-servicos',
    'prazo e dia nas bordas (48 meses, dia 31)',
    { ...PRESTACAO, termMonths: 48, dueDay: 31 },
  ],
  ['prestacao-de-servicos', 'valor no teto', { ...PRESTACAO, amount: MONEY_MAX }],
  ['prestacao-de-servicos', 'valor de 1 centavo', { ...PRESTACAO, amount: MONEY_MIN }],
];

async function setup(id: string) {
  const template = templates.latest(id);
  const clientSchema = await loadClientSchema(id);
  if (!template || !clientSchema) throw new Error(`sem template ${id}`);
  return { template, fields: template.fields.map((f) => f.meta), clientSchema };
}

describe('Corrigir dados: ida e volta dá exatamente os mesmos dados', () => {
  it('os dados de exemplo são o que o servidor grava (já normalizados)', async () => {
    // Pré-condição do teste: sem isso a "ida e volta" compararia coisas diferentes.
    for (const [id, , values] of CASES) {
      const { template } = await setup(id);
      expect(template.schema.parse(values)).toEqual(values);
    }
  });

  it.each(CASES)('%s: %s', async (id, _, values) => {
    const { template, fields, clientSchema } = await setup(id);

    const texts = toFormValues(fields, clientSchema, values);
    if (!texts) throw new Error('toFormValues recusou dado válido');
    const back = template.schema.parse(toFormData(fields, texts));

    expect(back).toEqual(values);
    // `toEqual` ignora chave com `undefined`: confere as chaves também.
    expect(Object.keys(back).sort()).toEqual(Object.keys(values).sort());
  });

  it.each(CASES)('%s pelo sessionStorage (JSON): %s', async (id, _, values) => {
    const { template, fields, clientSchema } = await setup(id);
    const storage = new FakeStorage();

    saveHandoff(storage, id, values, NOW);
    const texts = toFormValues(fields, clientSchema, takeHandoff(storage, id, NOW));
    if (!texts) throw new Error('toFormValues recusou dado válido');

    expect(template.schema.parse(toFormData(fields, texts))).toEqual(values);
  });

  it.each(CASES)('%s: todo campo vira texto (nunca undefined): %s', async (id, _, values) => {
    const { fields, clientSchema } = await setup(id);

    const texts = toFormValues(fields, clientSchema, values);

    for (const field of fields) expect(typeof texts?.[field.name]).toBe('string');
  });
});

/**
 * Dígitos verificadores do CNPJ alfanumérico (mesma regra de `isValidCnpj`), para montar
 * CNPJs fictícios com dígito válido a partir de uma raiz qualquer.
 */
function withCheckDigits(base12: string): string {
  const weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const v = [...base12].map((c) => c.charCodeAt(0) - 48);
  const dv = (length: number) => {
    const w = weights.slice(weights.length - length);
    const rest = w.reduce((acc, x, i) => acc + x * v[i], 0) % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  v.push(dv(12));
  v.push(dv(13));
  return base12 + v[12] + v[13];
}

/**
 * Regressão (corrigido na #30): `maskCpfOrCnpj` tira um rótulo "CPF"/"CNPJ" do começo
 * do texto (para quem cola "CPF: 529..."). Mas o CNPJ alfanumérico pode COMEÇAR com essas
 * letras: a máscara corta o começo do próprio CNPJ e o campo vira outro documento.
 * No "Corrigir dados" isso preenche o formulário com um documento diferente do gravado
 * (ou inválido, com erro num campo que a pessoa nem mexeu). O mesmo vale para quem digita.
 * Correção: o rótulo só sai quando vem seguido de separador (`:`, `-` ou espaço).
 */
describe('regressão: CNPJ alfanumérico que começa com "CPF" ou "CNPJ"', () => {
  const PREFIXED = [withCheckDigits('CPF123450001'), withCheckDigits('CNPJ12340001')];

  it('pré-condição: os CNPJs fictícios têm dígito válido', () => {
    for (const cnpj of PREFIXED) expect(isValidCnpj(cnpj)).toBe(true);
  });

  it.each(PREFIXED)('%s: a máscara mantém o CNPJ inteiro', (cnpj) => {
    const masked = maskCpfOrCnpj(cnpj);

    expect(masked.replace(/[./-]/g, '')).toBe(cnpj);
  });

  it.each(PREFIXED)('%s: ida e volta do recibo devolve o mesmo CNPJ', async (cnpj) => {
    const { template, fields, clientSchema } = await setup('recibo');
    const values = { ...RECIBO, receiverDocument: cnpj };

    const texts = toFormValues(fields, clientSchema, values);
    const back = texts ? template.schema.safeParse(toFormData(fields, texts)) : null;

    expect(back?.success && back.data).toEqual(values);
  });
});
