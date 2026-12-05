import { describe, expect, it } from 'vitest';
import { NOT_INFORMED } from '../../../../src/domain/format/field-value';
import {
  newDraftOrder,
  ORDER_STATUSES,
  RETENTION_DAYS,
  UNPAID_RETENTION_HOURS,
  type Order,
} from '../../../../src/domain/orders';
import { defineTemplate, type TemplateCatalog } from '../../../../src/domain/templates';
import { generateToken, hashToken } from '../../../../src/domain/token';
import {
  buildReviewSections,
  getOrderReview,
} from '../../../../src/domain/use-cases/get-order-review';
import { inGroup, textField, type FieldMeta } from '../../../../src/domain/validation/fields';
import { templates } from '../../../../src/templates';
import { recibo } from '../../../../src/templates/recibo';
import { createRegistry } from '../../../../src/templates/registry';
import { FakeClock } from '../../helpers/fake-clock';
import { InMemoryOrderRepository } from '../../helpers/in-memory-order-repository';
import { reciboFormData } from '../../../helpers/order-fixtures';
import { CNPJ_ALPHANUMERIC, CNPJ_NUMERIC, CPF_A, CPF_B } from '../../helpers/template-pdf';

const CRIADO_EM = new Date('2026-12-03T15:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/* Entradas válidas fictícias dos 4 documentos (CPF/CNPJ com dígito válido). */
const INPUTS: Record<string, Record<string, unknown>> = {
  recibo: reciboFormData({ payerDocument: undefined, receiverDocument: CNPJ_ALPHANUMERIC }),
  'contrato-de-aluguel': {
    landlordName: 'Fulano de Tal Exemplo',
    landlordDocument: CPF_A,
    landlordAddress: 'Rua das Acácias, 45, Centro, Campinas/SP',
    tenantName: 'Empresa Exemplo Ltda',
    tenantDocument: CNPJ_NUMERIC,
    propertyAddress: 'Rua das Flores, 123, apto 12, São Paulo/SP',
    propertyCep: '01310-100',
    purpose: 'comercial',
    termMonths: 30,
    startDate: '2027-01-01',
    rentAmount: 250_000,
    dueDay: 10,
    adjustmentIndex: 'igpm',
    guarantee: 'fiador',
    penaltyRents: 0,
    city: 'São Paulo',
    signDate: '2026-12-20',
  },
  'declaracao-de-residencia': {
    declarantName: 'Fulano de Tal Exemplo',
    declarantCpf: CPF_A,
    address: 'Rua das Flores, 123, apto 12, São Paulo/SP',
    cep: '01310-100',
    purpose: 'abertura de conta bancária',
    city: 'São Paulo',
    date: '2026-12-03',
  },
  'prestacao-de-servicos': {
    clientName: 'Fulano de Tal Exemplo',
    clientDocument: CPF_A,
    providerName: 'Beltrana Exemplo da Silva',
    providerDocument: CPF_B,
    serviceDescription:
      'Manutenção elétrica “preventiva” & (troca) — 50% nº 1º.\nTroca de disjuntores.',
    termMonths: 6,
    startDate: '2027-01-04',
    paymentSchedule: 'mensal',
    amount: 180_000,
    dueDay: 5,
    city: 'Belo Horizonte',
    signDate: '2026-12-20',
  },
};

async function seed(
  orders: InMemoryOrderRepository,
  overrides: Partial<Order> = {},
  templateId = 'recibo',
) {
  const token = generateToken();
  const order: Order = {
    ...newDraftOrder({
      id: crypto.randomUUID(),
      tokenHash: await hashToken(token),
      templateId,
      templateVersion: 1,
      formData: INPUTS[templateId] ?? {},
      email: null,
      priceCents: 990,
      now: CRIADO_EM,
    }),
    ...overrides,
  };
  orders.seed(order);
  return { token, order };
}

function deps(catalog: TemplateCatalog = templates) {
  const orders = new InMemoryOrderRepository();
  const clock = new FakeClock(CRIADO_EM);
  return { orders, clock, templates: catalog };
}

describe('getOrderReview: os 4 documentos, genérico pelos campos', () => {
  it.each(templates.list().map((t) => t.meta.id))(
    '%s: uma linha por campo, na ordem do formulário, nas seções dele',
    async (id) => {
      const d = deps();
      const { token } = await seed(d.orders, {}, id);
      const template = templates.get(id, 1);

      const result = await getOrderReview(token, d);

      if (!result.ok || !template) throw new Error('esperava ok');
      expect(result.templateId).toBe(id);
      const labels = result.sections.flatMap((s) => s.items.map((i) => i.label));
      expect(labels).toEqual(template.fields.map((f) => f.meta.label));
      const groups = [...new Set(template.fields.map((f) => f.meta.group ?? null))];
      expect(result.sections.map((s) => s.label)).toEqual(groups);
      for (const item of result.sections.flatMap((s) => s.items)) {
        expect(item.value).not.toBe('');
      }
      // `values` são os dados validados: passam de novo no schema e dão o mesmo resultado.
      expect(template.schema.parse(result.values)).toEqual(result.values);
    },
  );

  it('recibo: cada tipo formatado (opcional vazio, CNPJ alfanumérico, dinheiro, opção, data)', async () => {
    const d = deps();
    const { token } = await seed(d.orders);

    const result = await getOrderReview(token, d);

    if (!result.ok) throw new Error('esperava ok');
    expect(result.sections).toEqual([
      {
        label: 'Quem pagou',
        items: [
          { label: 'Nome de quem pagou', value: 'Zzqpagador Ficticio Exemplo' },
          { label: 'CPF ou CNPJ de quem pagou', value: NOT_INFORMED },
        ],
      },
      {
        label: 'Quem recebeu',
        items: [
          { label: 'Nome de quem recebeu', value: 'Zzqrecebedora Inventada Silva' },
          { label: 'CPF ou CNPJ de quem recebeu', value: 'CNPJ 12.ABC.345/01DE-35' },
        ],
      },
      {
        label: 'Pagamento',
        items: [
          { label: 'Valor recebido', value: 'R$ 1.500,00' },
          { label: 'Referente a', value: 'aluguel zzqdescricao da Rua Imaginaria, 123' },
          { label: 'Forma de pagamento', value: 'Pix' },
        ],
      },
      {
        label: 'Assinatura',
        items: [
          { label: 'Cidade', value: 'Zzqcidade' },
          { label: 'Data do recibo', value: '3 de dezembro de 2026' },
        ],
      },
    ]);
    // Normalizado: CNPJ sem pontuação, dinheiro em centavos, opcional ausente.
    expect(result.values).toMatchObject({ receiverDocument: '12ABC34501DE35', amount: 150_000 });
    expect(result.values?.payerDocument).toBeUndefined();
  });

  it('prestação: textarea com quebra de linha e caracteres especiais vai como está', async () => {
    const d = deps();
    const { token } = await seed(d.orders, {}, 'prestacao-de-servicos');

    const result = await getOrderReview(token, d);

    if (!result.ok) throw new Error('esperava ok');
    const item = result.sections
      .flatMap((s) => s.items)
      .find((i) => i.value.includes('disjuntores'));
    expect(item?.value).toBe(
      'Manutenção elétrica “preventiva” & (troca) — 50% nº 1º.\nTroca de disjuntores.',
    );
  });

  it('usa a versão GRAVADA do template (rótulos da v1 mesmo com v2 no registro)', async () => {
    const v2 = defineTemplate({
      meta: { ...recibo.meta, version: 2 },
      fields: [textField({ name: 'outro', label: 'Campo só da v2', maxLength: 10 })],
      render: async () => new Uint8Array(),
    });
    const d = deps(createRegistry([recibo, v2]));
    const { token } = await seed(d.orders);

    const result = await getOrderReview(token, d);

    if (!result.ok) throw new Error('esperava ok');
    expect(result.sections[0]?.items[0]?.label).toBe('Nome de quem pagou');
  });
});

describe('getOrderReview: quem não vê', () => {
  it.each(ORDER_STATUSES.filter((s) => s !== 'draft' && s !== 'awaiting_payment'))(
    'status %s → not_found',
    async (status) => {
      const d = deps();
      const { token } = await seed(d.orders, { status });
      expect(await getOrderReview(token, d)).toEqual({ ok: false, error: 'not_found' });
    },
  );

  it('values só em draft; em awaiting_payment as seções vêm sem values', async () => {
    const d = deps();
    const draft = await seed(d.orders);
    const awaiting = await seed(d.orders, { status: 'awaiting_payment' });

    const a = await getOrderReview(draft.token, d);
    const b = await getOrderReview(awaiting.token, d);

    if (!a.ok || !b.ok) throw new Error('esperava ok');
    expect(a.values).toBeDefined();
    expect('values' in b).toBe(false);
    expect(b.sections).toEqual(a.sections);
  });

  it.each(['draft', 'awaiting_payment'] as const)('status %s → ok', async (status) => {
    const d = deps();
    const { token } = await seed(d.orders, { status });
    expect((await getOrderReview(token, d)).ok).toBe(true);
  });

  it('token mal formado ou desconhecido → not_found', async () => {
    const d = deps();
    await seed(d.orders);
    expect(await getOrderReview('lixo', d)).toEqual({ ok: false, error: 'not_found' });
    expect(await getOrderReview(generateToken(), d)).toEqual({ ok: false, error: 'not_found' });
  });

  it('não pago há 48 h (cron ainda não limpou) → not_found', async () => {
    const d = deps();
    const { token } = await seed(d.orders, { status: 'awaiting_payment' });
    d.clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS);
    expect(await getOrderReview(token, d)).toEqual({ ok: false, error: 'not_found' });
  });

  it('um instante antes das 48 h → ok', async () => {
    const d = deps();
    const { token } = await seed(d.orders);
    d.clock.advance(UNPAID_RETENTION_HOURS * HOUR_MS - 1);
    expect((await getOrderReview(token, d)).ok).toBe(true);
  });

  it('dados já apagados (formData null) → not_found', async () => {
    const d = deps();
    const { token } = await seed(d.orders, { formData: null });
    expect(await getOrderReview(token, d)).toEqual({ ok: false, error: 'not_found' });
  });

  it('vencido pelo prazo de 30 dias → not_found', async () => {
    const d = deps();
    const { token } = await seed(d.orders);
    d.clock.advance(RETENTION_DAYS * DAY_MS);
    expect(await getOrderReview(token, d)).toEqual({ ok: false, error: 'not_found' });
  });
});

describe('getOrderReview: falhas nossas → review_failed com o id do pedido', () => {
  it('dado gravado que o schema não aceita mais', async () => {
    const d = deps();
    const { token, order } = await seed(d.orders, {
      formData: reciboFormData({ receiverDocument: '529.982.247-24' }),
    });

    const result = await getOrderReview(token, d);

    expect(result).toMatchObject({ ok: false, error: 'review_failed', orderId: order.id });
  });

  it('versão gravada sumiu do registro', async () => {
    const d = deps();
    const { token, order } = await seed(d.orders, { templateVersion: 99 });

    const result = await getOrderReview(token, d);

    expect(result).toMatchObject({ ok: false, error: 'review_failed', orderId: order.id });
  });
});

describe('buildReviewSections', () => {
  const plain = (name: string) => textField({ name, label: name.toUpperCase(), maxLength: 9 });

  it('campos sem grupo formam seções sem rótulo, sem mudar a ordem', () => {
    const fields: FieldMeta[] = [
      plain('a'),
      ...inGroup('Grupo', [plain('b'), plain('c')]),
      plain('d'),
      plain('e'),
    ].map((f) => f.meta);

    const sections = buildReviewSections(fields, { a: '1', b: '2', c: '3', d: '4', e: '5' });

    expect(sections).toEqual([
      { label: null, items: [{ label: 'A', value: '1' }] },
      {
        label: 'Grupo',
        items: [
          { label: 'B', value: '2' },
          { label: 'C', value: '3' },
        ],
      },
      {
        label: null,
        items: [
          { label: 'D', value: '4' },
          { label: 'E', value: '5' },
        ],
      },
    ]);
  });

  it('grupo partido em dois trechos vira duas seções (não lança: leitura nunca quebra)', () => {
    const fields = [...inGroup('X', [plain('a')]), plain('b'), ...inGroup('X', [plain('c')])].map(
      (f) => f.meta,
    );

    expect(buildReviewSections(fields, { a: '1', b: '2', c: '3' }).map((s) => s.label)).toEqual([
      'X',
      null,
      'X',
    ]);
  });

  it('opcional ausente chamado "constructor" não lê o protótipo', () => {
    const fields = [plain('constructor')].map((f) => ({ ...f.meta, required: false }));
    expect(buildReviewSections(fields, {})[0]?.items[0]?.value).toBe(NOT_INFORMED);
  });
});
