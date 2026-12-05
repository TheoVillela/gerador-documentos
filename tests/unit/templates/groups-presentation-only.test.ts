/**
 * O `group` dos campos é só apresentação (seções do formulário). Prova: o mesmo
 * template, com e sem os grupos, em VÁRIAS entradas válidas e inválidas:
 * - valida igual (dados normalizados, issues do Zod e os `fields` do 422);
 * - aplica as mesmas regras entre campos (`check`);
 * - gera o PDF idêntico byte a byte, na prévia e no final;
 * - o schema do navegador (com grupos) dá o mesmo resultado do servidor sem grupos;
 * - a API responde igual na criação do pedido e grava o mesmo pedido.
 * Por isso pôr ou mudar grupos não sobe `template_version`.
 */
import { describe, expect, it } from 'vitest';
import { createApi } from '../../../src/api/app';
import type { Deps } from '../../../src/api/deps';
import { loadClientSchema } from '../../../src/components/form/schemas';
import type { FileStorage, PaymentRepository } from '../../../src/domain/ports';
import { defineTemplate, type DocumentTemplate } from '../../../src/domain/templates';
import { hashToken, isValidTokenFormat } from '../../../src/domain/token';
import { fieldErrors } from '../../../src/domain/validation/field-errors';
import type { Field } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';
import * as aluguelMeta from '../../../src/templates/contrato-de-aluguel/meta';
import * as aluguelRender from '../../../src/templates/contrato-de-aluguel/render';
import * as aluguelSchema from '../../../src/templates/contrato-de-aluguel/schema';
import * as declaracaoMeta from '../../../src/templates/declaracao-de-residencia/meta';
import * as declaracaoRender from '../../../src/templates/declaracao-de-residencia/render';
import * as declaracaoSchema from '../../../src/templates/declaracao-de-residencia/schema';
import * as prestacaoMeta from '../../../src/templates/prestacao-de-servicos/meta';
import * as prestacaoRender from '../../../src/templates/prestacao-de-servicos/render';
import * as prestacaoSchema from '../../../src/templates/prestacao-de-servicos/schema';
import * as reciboMeta from '../../../src/templates/recibo/meta';
import * as reciboRender from '../../../src/templates/recibo/render';
import * as reciboSchema from '../../../src/templates/recibo/schema';
import { createRegistry } from '../../../src/templates/registry';
import { FakeCaptcha } from '../../helpers/order-fixtures';
import { FakeClock } from '../helpers/fake-clock';
import { FakePaymentProvider } from '../helpers/fake-payment-provider';
import { allowAllRateLimiters } from '../helpers/fake-rate-limiter';
import { InMemoryOrderRepository } from '../helpers/in-memory-order-repository';
import {
  CNPJ_ALPHANUMERIC,
  CNPJ_NUMERIC,
  CPF_A,
  CPF_B,
  CPF_C,
  CREATED_AT,
  LONGEST_AMOUNT,
} from '../helpers/template-pdf';
import { PDF_TEST_TIMEOUT_MS } from '../helpers/timeouts';

/** Mesmos campos, sem `group` (o tipo da tupla não muda: só sai um metadado de tela). */
function withoutGroups<const F extends readonly Field[]>(fields: F): F {
  const stripped = fields.map((f) => {
    const meta = { ...f.meta };
    delete meta.group;
    return { ...f, meta };
  });
  return stripped as unknown as F;
}

type Input = Record<string, unknown>;

/** Cópia da entrada base com trocas e campos removidos (ausentes, não vazios). */
function variant(base: Input, overrides: Input = {}, omit: string[] = []): Input {
  const out: Input = { ...base, ...overrides };
  for (const key of omit) delete out[key];
  return out;
}

interface Case {
  id: string;
  /** Cópia de controle: mesmos campos, `check` e `render`, sem nenhum `group`. */
  ungrouped: DocumentTemplate;
  /** Entradas válidas que passam por caminhos diferentes do texto do PDF. */
  valid: Input[];
  /** Entradas que só o `check` recusa (cada campo, sozinho, é válido). */
  checkOnly: Input[];
}

/* Dados fictícios (CPF/CNPJ com dígito válido, sem relação com pessoas reais). */
const reciboBase: Input = {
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

const aluguelBase: Input = {
  landlordName: 'Fulano de Tal Exemplo',
  landlordDocument: CPF_A,
  landlordAddress: 'Rua das Acácias, 45, Centro, Campinas/SP',
  tenantName: 'Empresa Exemplo Ltda',
  tenantDocument: CNPJ_NUMERIC,
  propertyAddress: 'Rua das Flores, 123, apto 12, Jardim Exemplo, São Paulo/SP',
  propertyCep: '01310-100',
  purpose: 'residencial',
  termMonths: 30,
  startDate: '2027-01-01',
  rentAmount: 250_000,
  dueDay: 10,
  adjustmentIndex: 'igpm',
  guarantee: 'caucao',
  depositRents: 2,
  penaltyRents: 3,
  city: 'São Paulo',
  signDate: '2026-12-20',
};

const declaracaoBase: Input = {
  declarantName: 'Fulano de Tal Exemplo',
  declarantCpf: CPF_A,
  address: 'Rua das Flores, 123, apto 12, Jardim Exemplo, São Paulo/SP',
  cep: '01310-100',
  purpose: 'abertura de conta bancária',
  city: 'São Paulo',
  date: '2026-12-03',
};

const prestacaoBase: Input = {
  clientName: 'Fulano de Tal Exemplo',
  clientDocument: CPF_A,
  providerName: 'Beltrana Exemplo da Silva',
  providerDocument: CPF_B,
  serviceDescription: 'Manutenção elétrica preventiva.\nTroca de disjuntores.',
  termMonths: 6,
  startDate: '2027-01-04',
  paymentSchedule: 'mensal',
  amount: 180_000,
  dueDay: 5,
  city: 'Belo Horizonte',
  signDate: '2026-12-20',
};

/** Texto com acento, aspas tipográficas e caracteres que costumam quebrar layout. */
const TRICKY = 'Ação “teste” — & "duplas" (çãõ) ÁÉÍÓÚ 50% nº 1º';

const cases: Case[] = [
  {
    id: 'recibo',
    ungrouped: defineTemplate({
      meta: reciboMeta.meta,
      fields: withoutGroups(reciboSchema.fields),
      render: reciboRender.render,
    }),
    valid: [
      reciboBase,
      variant(
        reciboBase,
        { receiverDocument: CNPJ_ALPHANUMERIC, amount: 1, paymentMethod: 'cheque' },
        ['payerDocument'],
      ),
      variant(reciboBase, {
        payerDocument: CNPJ_NUMERIC,
        amount: LONGEST_AMOUNT,
        description: TRICKY,
        paymentMethod: 'boleto',
        city: 'Ñandú',
      }),
      variant(reciboBase, { amount: 1_000_000_000, description: 'W'.repeat(300) }),
    ],
    checkOnly: [],
  },
  {
    id: 'contrato-de-aluguel',
    ungrouped: defineTemplate({
      meta: aluguelMeta.meta,
      fields: withoutGroups(aluguelSchema.fields),
      check: aluguelSchema.check,
      render: aluguelRender.render,
    }),
    valid: [
      aluguelBase,
      variant(
        aluguelBase,
        {
          landlordDocument: CNPJ_ALPHANUMERIC,
          tenantDocument: CPF_B,
          purpose: 'comercial',
          guarantee: 'fiador',
          penaltyRents: 0,
          adjustmentIndex: 'ipca',
        },
        ['depositRents'],
      ),
      variant(
        aluguelBase,
        { guarantee: 'sem-garantia', termMonths: 119, dueDay: 31, adjustmentIndex: 'inpc' },
        ['depositRents'],
      ),
      variant(
        aluguelBase,
        {
          guarantee: 'seguro-fianca',
          termMonths: 1,
          rentAmount: LONGEST_AMOUNT,
          landlordAddress: TRICKY,
        },
        ['depositRents'],
      ),
      variant(aluguelBase, { depositRents: 3, rentAmount: 1 }),
    ],
    checkOnly: [
      variant(aluguelBase, {}, ['depositRents']), // caução sem quantos aluguéis
      variant(aluguelBase, { guarantee: 'fiador' }), // caução fora da garantia por caução
    ],
  },
  {
    id: 'declaracao-de-residencia',
    ungrouped: defineTemplate({
      meta: declaracaoMeta.meta,
      fields: withoutGroups(declaracaoSchema.fields),
      render: declaracaoRender.render,
    }),
    valid: [
      declaracaoBase,
      variant(declaracaoBase, { declarantCpf: CPF_C }, ['purpose']),
      variant(declaracaoBase, { address: 'Ç'.repeat(200), purpose: TRICKY }),
    ],
    checkOnly: [],
  },
  {
    id: 'prestacao-de-servicos',
    ungrouped: defineTemplate({
      meta: prestacaoMeta.meta,
      fields: withoutGroups(prestacaoSchema.fields),
      check: prestacaoSchema.check,
      render: prestacaoRender.render,
    }),
    valid: [
      prestacaoBase,
      variant(
        prestacaoBase,
        { paymentSchedule: 'unico', dueDate: '2027-02-01', paymentTerms: 'Pix na entrega.' },
        ['dueDay'],
      ),
      variant(
        prestacaoBase,
        {
          paymentSchedule: 'etapas',
          paymentTerms: '50% na assinatura e 50% na entrega',
          clientDocument: CNPJ_ALPHANUMERIC,
          amount: LONGEST_AMOUNT,
        },
        ['dueDay'],
      ),
      variant(prestacaoBase, {
        serviceDescription: Array.from({ length: 20 }, (_, i) => `Etapa ${i + 1}: ação “ç”`).join(
          '\n',
        ),
        termMonths: 48,
      }),
    ],
    checkOnly: [
      variant(prestacaoBase, {}, ['dueDay']), // mensal sem dia do vencimento
      variant(prestacaoBase, { paymentSchedule: 'unico', dueDate: '2027-02-01' }), // dia mensal na parcela única
      variant(prestacaoBase, { paymentSchedule: 'etapas' }, ['dueDay']), // etapas sem condições
      variant(prestacaoBase, { serviceDescription: 'a\n'.repeat(20) + 'a' }), // 21 linhas
    ],
  },
];

/** Valores ruins para trocar em cada campo, um de cada vez. */
const BAD_VALUES: unknown[] = ['', '   ', 'x'.repeat(5_000), -1, 0, 1.5, {}, [], null, true];

/**
 * Mutações da entrada base: formas ruins do corpo + cada campo ausente ou com um valor
 * ruim, um de cada vez, + as que só o `check` recusa. Algumas continuam válidas (ex.: ''
 * num campo opcional, 0 na multa): `invalidInputs` filtra.
 */
function mutatedInputs(c: Case): unknown[] {
  const [base] = c.valid;
  if (!base) throw new Error('caso sem entrada válida');
  const inputs: unknown[] = [{}, null, 'x', 42, [], { ...base, inventado: 'Fulano' }];
  for (const name of c.ungrouped.fields.map((f) => f.name)) {
    inputs.push(variant(base, {}, [name]));
    for (const bad of BAD_VALUES) inputs.push(variant(base, { [name]: bad }));
  }
  return [...inputs, ...c.checkOnly];
}

/** As mutações que o schema recusa (a maioria). */
const invalidInputs = (c: Case): unknown[] =>
  mutatedInputs(c).filter((input) => !c.ungrouped.schema.safeParse(input).success);

const allInputs = (c: Case): unknown[] => [...c.valid, ...mutatedInputs(c)];

const issuesOf = (result: { success: boolean; error?: { issues: unknown[] } }) =>
  result.success ? [] : (result.error?.issues ?? []);

function registered(id: string): DocumentTemplate {
  const template = templates.latest(id);
  if (!template) throw new Error(`template não registrado: ${id}`);
  return template;
}

describe.each(cases)('$id: grupos são só apresentação', { timeout: PDF_TEST_TIMEOUT_MS }, (c) => {
  const grouped = registered(c.id);
  const known = new Set(grouped.fields.map((f) => f.name));

  it('o template registrado tem grupos e a cópia de controle não tem nenhum', () => {
    expect(grouped.fields.every((f) => f.meta.group !== undefined)).toBe(true);
    expect(c.ungrouped.fields.some((f) => f.meta.group !== undefined)).toBe(false);
    expect(c.ungrouped.meta).toBe(grouped.meta);
  });

  it('com e sem grupos, os campos são os mesmos, na mesma ordem e com o mesmo schema', () => {
    expect(grouped.fields.map((f) => f.name)).toEqual(c.ungrouped.fields.map((f) => f.name));
    grouped.fields.forEach((f, i) => expect(f.schema).toBe(c.ungrouped.fields[i]?.schema));
  });

  it('as entradas válidas do caso são válidas de fato (sanidade)', () => {
    for (const input of c.valid) expect(issuesOf(grouped.schema.safeParse(input))).toEqual([]);
  });

  it('as entradas só do check falham só por issues custom (sanidade)', () => {
    for (const input of c.checkOnly) {
      const result = grouped.schema.safeParse(input);
      expect(result.success).toBe(false);
      expect(result.error?.issues.every((i) => i.code === 'custom')).toBe(true);
    }
  });

  it('a maior parte das mutações é inválida (sanidade: o teste de 422 tem o que comparar)', () => {
    expect(invalidInputs(c).length).toBeGreaterThan(mutatedInputs(c).length / 2);
  });

  it('entradas válidas: mesmos dados normalizados com e sem grupos', () => {
    for (const input of c.valid) {
      expect(grouped.schema.parse(input)).toEqual(c.ungrouped.schema.parse(input));
    }
  });

  it('entradas inválidas: mesmas issues do Zod e mesmos `fields` do 422, com e sem grupos', () => {
    for (const input of invalidInputs(c)) {
      const a = grouped.schema.safeParse(input);
      const b = c.ungrouped.schema.safeParse(input);

      expect(a.success).toBe(b.success);
      expect(issuesOf(a)).toEqual(issuesOf(b));
      if (a.error && b.error)
        expect(fieldErrors(a.error, known)).toEqual(fieldErrors(b.error, known));
    }
  });

  it('o schema do navegador (com grupos) responde igual ao servidor sem grupos', async () => {
    const client = await loadClientSchema(c.id);
    if (!client) throw new Error('sem schema no navegador');

    for (const input of allInputs(c)) {
      const a = client.safeParse(input);
      const b = c.ungrouped.schema.safeParse(input);
      expect(a.success).toBe(b.success);
      expect(issuesOf(a)).toEqual(issuesOf(b));
      if (a.success && b.success) expect(a.data).toEqual(b.data);
    }
  });

  it.each([true, false])(
    'com e sem grupos, o PDF é idêntico byte a byte em todas as entradas válidas (prévia: %s)',
    async (preview) => {
      const options = { preview, createdAt: CREATED_AT };
      for (const input of c.valid) {
        const withGroups = await grouped.generate(input, options);
        const without = await c.ungrouped.generate(input, options);

        expect(Buffer.from(without).equals(Buffer.from(withGroups))).toBe(true);
      }
    },
  );
});

describe('API: criar pedido com e sem grupos', () => {
  const NOW = '2026-12-03T15:00:00.000Z';

  function setup(catalog: Deps['templates']) {
    const orders = new InMemoryOrderRepository();
    const deps: Deps = {
      orders,
      payments: {} as PaymentRepository,
      paymentProvider: new FakePaymentProvider(),
      files: {} as FileStorage,
      clock: new FakeClock(NOW),
      captcha: new FakeCaptcha('ok'),
      templates: catalog,
      email: { enabled: false, reason: 'api_key_missing' },
      rateLimiters: allowAllRateLimiters(),
      healthChecks: {},
    };
    return { api: createApi(() => deps), orders };
  }

  type Api = ReturnType<typeof setup>['api'];

  const post = (api: Api, templateId: string, formData: unknown) =>
    api.request('/api/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId, formData, captchaToken: 'captcha-ficticio' }),
    });

  const ungroupedCatalog = createRegistry(cases.map((c) => c.ungrouped));

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: mesmo status e mesmo corpo em todas as entradas inválidas (422 campo a campo)',
    async (_id, c) => {
      const grouped = setup(templates);
      const ungrouped = setup(ungroupedCatalog);

      // JSON não carrega `undefined`/funções; o que sai no corpo é o que conta.
      for (const input of invalidInputs(c)) {
        const a = await post(grouped.api, c.id, input);
        const b = await post(ungrouped.api, c.id, input);

        expect(a.status).toBe(b.status);
        expect(await a.json()).toEqual(await b.json());
      }
      expect(grouped.orders.all()).toEqual([]);
      expect(ungrouped.orders.all()).toEqual([]);
    },
  );

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: entradas válidas criam o mesmo pedido (dados, versão e preço) com e sem grupos',
    async (_id, c) => {
      const grouped = setup(templates);
      const ungrouped = setup(ungroupedCatalog);

      for (const input of c.valid) {
        const a = await post(grouped.api, c.id, input);
        const b = await post(ungrouped.api, c.id, input);
        expect(a.status).toBe(201);
        expect(b.status).toBe(201);

        const tokenA = ((await a.json()) as { token: string }).token;
        const tokenB = ((await b.json()) as { token: string }).token;
        expect(isValidTokenFormat(tokenA) && isValidTokenFormat(tokenB)).toBe(true);

        const orderA = await grouped.orders.findByTokenHash(await hashToken(tokenA));
        const orderB = await ungrouped.orders.findByTokenHash(await hashToken(tokenB));
        const comparable = (o: typeof orderA) => ({
          templateId: o?.templateId,
          templateVersion: o?.templateVersion,
          priceCents: o?.priceCents,
          formData: o?.formData,
          status: o?.status,
        });
        expect(orderA).not.toBeNull();
        expect(comparable(orderA)).toEqual(comparable(orderB));
      }
    },
  );

  it.each(cases.map((c) => [c.id, c] as const))(
    '%s: a prévia baixada pela API é o mesmo PDF com e sem grupos',
    async (_id, c) => {
      const grouped = setup(templates);
      const ungrouped = setup(ungroupedCatalog);
      const preview = async (api: Api) => {
        const created = await post(api, c.id, c.valid[0]);
        const { token } = (await created.json()) as { token: string };
        const res = await api.request('/api/orders/current/preview', {
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(200);
        return Buffer.from(await res.arrayBuffer());
      };

      expect((await preview(grouped.api)).equals(await preview(ungrouped.api))).toBe(true);
    },
  );
});

describe('versões', () => {
  it('pôr grupos não mudou o template_version de nenhum documento', () => {
    expect(Object.fromEntries(templates.list().map((t) => [t.meta.id, t.meta.version]))).toEqual({
      recibo: 1,
      'contrato-de-aluguel': 1,
      'declaracao-de-residencia': 1,
      'prestacao-de-servicos': 1,
    });
  });
});
