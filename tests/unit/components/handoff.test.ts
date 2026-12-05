/**
 * "Corrigir dados": a passagem pelo sessionStorage (lê e apaga, confere o documento) e a
 * conversão dos dados gravados de volta para os textos do formulário.
 * Dados fictícios (CPF/CNPJ com dígito válido, sem relação com pessoas reais).
 */
import { describe, expect, it } from 'vitest';
import { toFormData } from '../../../src/components/form/form-data';
import {
  createHandoffFill,
  discardHandoff,
  fillIfEmpty,
  HANDOFF_KEY,
  HANDOFF_MAX_AGE_MS,
  saveHandoff,
  takeHandoff,
  toFormValues,
  type HandoffStorage,
} from '../../../src/components/form/handoff';
import { loadClientSchema } from '../../../src/components/form/schemas';
import { defineTemplate } from '../../../src/domain/templates';
import { textField } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';
import { recibo } from '../../../src/templates/recibo';
import { CNPJ_ALPHANUMERIC, CNPJ_NUMERIC, CPF_A, CPF_B } from '../helpers/template-pdf';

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

class BlockedStorage implements HandoffStorage {
  getItem(): string | null {
    throw new DOMException('blocked', 'SecurityError');
  }
  setItem() {
    throw new DOMException('quota', 'QuotaExceededError');
  }
  removeItem() {
    throw new DOMException('blocked', 'SecurityError');
  }
}

/** Dados como o servidor devolve em `values` (já normalizados). */
const STORED: Record<string, Record<string, unknown>> = {
  recibo: {
    payerName: 'Fulano de Tal Exemplo',
    receiverName: 'Beltrana Exemplo da Silva',
    receiverDocument: '12ABC34501DE35',
    amount: 123_450,
    description: 'aluguel de dezembro de 2026',
    paymentMethod: 'transferencia',
    city: 'São Paulo',
    date: '2026-12-03',
  },
  'contrato-de-aluguel': {
    landlordName: 'Fulano de Tal Exemplo',
    landlordDocument: '52998224725',
    landlordAddress: 'Rua das Acácias, 45, Centro, Campinas/SP',
    tenantName: 'Empresa Exemplo Ltda',
    tenantDocument: '11222333000181',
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
  },
  'declaracao-de-residencia': {
    declarantName: 'Fulano de Tal Exemplo',
    declarantCpf: '52998224725',
    address: 'Rua das Flores, 123, apto 12, São Paulo/SP',
    cep: '01310100',
    purpose: 'abertura de conta bancária',
    city: 'São Paulo',
    date: '2026-12-03',
  },
  'prestacao-de-servicos': {
    clientName: 'Fulano de Tal Exemplo',
    clientDocument: '52998224725',
    providerName: 'Beltrana Exemplo da Silva',
    providerDocument: '11144477735',
    serviceDescription: 'Manutenção elétrica.\nTroca de disjuntores.',
    termMonths: 6,
    startDate: '2027-01-04',
    paymentSchedule: 'mensal',
    amount: 180_000,
    dueDay: 5,
    city: 'Belo Horizonte',
    signDate: '2026-12-20',
  },
};

async function formOf(id: string) {
  const template = templates.latest(id);
  const schema = await loadClientSchema(id);
  if (!template || !schema) throw new Error(`sem template ${id}`);
  return { fields: template.fields.map((f) => f.meta), schema };
}

describe('takeHandoff: lê e apaga', () => {
  it('devolve os valores do documento certo e apaga a chave', () => {
    const storage = new FakeStorage();
    expect(saveHandoff(storage, 'recibo', { a: 1 }, NOW)).toBe(true);

    expect(takeHandoff(storage, 'recibo', NOW)).toEqual({ a: 1 });
    expect(storage.items.has(HANDOFF_KEY)).toBe(false);
    // Segunda leitura: nada (uso único).
    expect(takeHandoff(storage, 'recibo', NOW)).toBeNull();
  });

  it('de outro documento: descarta E apaga (dado pessoal não fica esquecido na aba)', () => {
    const storage = new FakeStorage();
    saveHandoff(storage, 'contrato-de-aluguel', { a: 1 }, NOW);

    expect(takeHandoff(storage, 'recibo', NOW)).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it.each([
    ['JSON quebrado', '{"templateId":'],
    ['não é objeto', '"recibo"'],
    ['null', 'null'],
    ['sem templateId', '{"values":{}}'],
    ['templateId de outro tipo', '{"templateId":1,"values":{}}'],
    ['gigante', JSON.stringify({ templateId: 'recibo', values: { x: 'a'.repeat(70_000) } })],
  ])('%s → null, e a chave some', (_, raw) => {
    const storage = new FakeStorage();
    storage.setItem(HANDOFF_KEY, raw);

    expect(takeHandoff(storage, 'recibo', NOW)).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('storage bloqueado (modo privado, cota): nada lança', () => {
    expect(saveHandoff(new BlockedStorage(), 'recibo', {}, NOW)).toBe(false);
    expect(takeHandoff(new BlockedStorage(), 'recibo', NOW)).toBeNull();
  });

  it('grava numa chave só', () => {
    const storage = new FakeStorage();
    saveHandoff(storage, 'recibo', { a: 1 }, NOW);
    saveHandoff(storage, 'recibo', { a: 2 }, NOW);
    expect([...storage.items.keys()]).toEqual([HANDOFF_KEY]);
  });
});

describe('toFormValues: dados gravados → textos do formulário', () => {
  it('recibo: dinheiro "1.234,50", CNPJ alfanumérico com máscara, opcional vazio, select pelo value', async () => {
    const { fields, schema } = await formOf('recibo');

    expect(toFormValues(fields, schema, STORED.recibo)).toEqual({
      payerName: 'Fulano de Tal Exemplo',
      payerDocument: '',
      receiverName: 'Beltrana Exemplo da Silva',
      receiverDocument: CNPJ_ALPHANUMERIC,
      amount: '1.234,50',
      description: 'aluguel de dezembro de 2026',
      paymentMethod: 'transferencia',
      city: 'São Paulo',
      date: '2026-12-03',
    });
  });

  it('aluguel: CPF, CNPJ numérico e CEP com máscara; inteiros como texto', async () => {
    const { fields, schema } = await formOf('contrato-de-aluguel');

    const values = toFormValues(fields, schema, STORED['contrato-de-aluguel']);

    expect(values).toMatchObject({
      landlordDocument: CPF_A,
      tenantDocument: CNPJ_NUMERIC,
      propertyCep: '01310-100',
      termMonths: '30',
      depositRents: '2',
      penaltyRents: '0',
      rentAmount: '2.500,00',
      startDate: '2027-01-01',
    });
  });

  it('prestação: textarea mantém a quebra de linha; CPF de quem presta com máscara', async () => {
    const { fields, schema } = await formOf('prestacao-de-servicos');

    const values = toFormValues(fields, schema, STORED['prestacao-de-servicos']);

    expect(values?.serviceDescription).toBe('Manutenção elétrica.\nTroca de disjuntores.');
    expect(values?.providerDocument).toBe(CPF_B);
  });

  it.each(Object.keys(STORED))(
    '%s: ida e volta (textos → toFormData → schema) dá os mesmos dados',
    async (id) => {
      const { fields, schema } = await formOf(id);

      const values = toFormValues(fields, schema, STORED[id]);
      if (!values) throw new Error('esperava valores');

      expect(schema.parse(toFormData(fields, values))).toEqual(schema.parse(STORED[id]));
      expect(Object.keys(values)).toEqual(fields.map((f) => f.name));
    },
  );

  it.each([
    ['CPF com dígito errado', { receiverDocument: '52998224724' }],
    ['campo desconhecido', { extra: 'x' }],
    ['dinheiro como texto', { amount: '1.234,50' }],
    ['opção que não existe', { paymentMethod: 'bitcoin' }],
    ['obrigatório faltando', { payerName: undefined }],
    ['caractere proibido', { city: 'São\u0000Paulo' }],
  ])('%s → null (formulário fica vazio)', async (_, override) => {
    const { fields, schema } = await formOf('recibo');

    expect(toFormValues(fields, schema, { ...STORED.recibo, ...override })).toBeNull();
  });

  it.each([null, 'texto', 42, []])('entrada que não é objeto (%j) → null', async (input) => {
    const { fields, schema } = await formOf('recibo');
    expect(toFormValues(fields, schema, input)).toBeNull();
  });

  it('dados de outro documento validados com o schema deste → null', async () => {
    const { fields, schema } = await formOf('recibo');
    expect(toFormValues(fields, schema, STORED['declaracao-de-residencia'])).toBeNull();
  });

  it('regra entre campos (check) também vale: caução sem quantidade → null', async () => {
    const { fields, schema } = await formOf('contrato-de-aluguel');
    const input = { ...STORED['contrato-de-aluguel'] };
    delete input.depositRents;
    expect(toFormValues(fields, schema, input)).toBeNull();
  });
});

/**
 * O caminho inteiro do formulário (`takeHandoff` → `toFormValues`) com o que pode estar
 * no sessionStorage: outra aba, extensão, versão antiga do site. Tudo fora do esperado
 * vira formulário vazio (`null`) e a chave some, sempre.
 */
describe('Corrigir dados: entrada hostil ou velha no sessionStorage', () => {
  async function receive(raw: string, id = 'recibo') {
    const storage = new FakeStorage();
    storage.setItem(HANDOFF_KEY, raw);
    const { fields, schema } = await formOf(id);
    const result = toFormValues(fields, schema, takeHandoff(storage, id, NOW));
    return { result, storage };
  }

  const payload = (values: unknown, templateId: unknown = 'recibo') =>
    JSON.stringify({ templateId, savedAt: NOW, values });

  it('pré-condição: o recibo de exemplo é aceito pelo mesmo caminho', async () => {
    const { result, storage } = await receive(payload(STORED.recibo));

    expect(result).not.toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it.each([
    ['chave extra', { ...STORED.recibo, extra: 'x' }],
    ['chave "constructor"', { ...STORED.recibo, constructor: 'x' }],
    ['chave "prototype"', { ...STORED.recibo, prototype: {} }],
    ['valores numa lista', [STORED.recibo]],
    ['valores como texto', JSON.stringify(STORED.recibo)],
    ['valores null', null],
    ['dinheiro quebrado (1,5 centavo)', { ...STORED.recibo, amount: 1.5 }],
    ['dinheiro negativo', { ...STORED.recibo, amount: -100 }],
    ['dinheiro acima do teto', { ...STORED.recibo, amount: 1_000_000_001 }],
    ['dinheiro zero', { ...STORED.recibo, amount: 0 }],
    ['documento como número', { ...STORED.recibo, receiverDocument: 52998224725 }],
    ['texto como objeto', { ...STORED.recibo, payerName: { toString: 'x' } }],
    ['texto como lista', { ...STORED.recibo, payerName: ['Fulano'] }],
    ['opção como booleano', { ...STORED.recibo, paymentMethod: true }],
    ['data em outro formato', { ...STORED.recibo, date: '03/12/2026' }],
    ['data que não existe', { ...STORED.recibo, date: '2026-02-30' }],
    ['data fora da faixa', { ...STORED.recibo, date: '1999-12-31' }],
    ['texto acima do tamanho', { ...STORED.recibo, payerName: 'a'.repeat(121) }],
    ['quebra de linha em campo de uma linha', { ...STORED.recibo, city: 'São\nPaulo' }],
  ])('%s → formulário vazio e a chave apagada', async (_, values) => {
    const { result, storage } = await receive(payload(values));

    expect(result).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('inteiro como texto ("30") no contrato → formulário vazio', async () => {
    const { result } = await receive(
      payload({ ...STORED['contrato-de-aluguel'], termMonths: '30' }, 'contrato-de-aluguel'),
      'contrato-de-aluguel',
    );
    expect(result).toBeNull();
  });

  it('"__proto__" dentro dos valores: recusado e o protótipo global fica limpo', async () => {
    const raw = payload(STORED.recibo).replace(
      '"payerName"',
      '"__proto__":{"poluido":"sim","payerDocument":"52998224725"},"payerName"',
    );

    const { result, storage } = await receive(raw);

    expect(result).toBeNull();
    expect(storage.items.size).toBe(0);
    expect(({} as Record<string, unknown>).poluido).toBeUndefined();
  });

  it('"__proto__" no topo levando templateId e values: não conta como do documento', async () => {
    const raw = JSON.stringify({ x: 1 }).replace('"x":1', `"__proto__":${payload(STORED.recibo)}`);

    const { result, storage } = await receive(raw);

    expect(result).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it.each([
    ['templateId com outra caixa', 'Recibo'],
    ['templateId com espaço', ' recibo'],
    ['templateId de outro documento', 'declaracao-de-residencia'],
    ['templateId vazio', ''],
    ['templateId lista', ['recibo']],
  ])('%s → formulário vazio e a chave apagada', async (_, templateId) => {
    const { result, storage } = await receive(payload(STORED.recibo, templateId));

    expect(result).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('sem a chave "values" → formulário vazio', async () => {
    const { result, storage } = await receive(JSON.stringify({ templateId: 'recibo' }));

    expect(result).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('dados de uma versão anterior que a versão atual não aceita → formulário vazio', async () => {
    // A chave não leva a versão: o que decide é o schema ATUAL. Simula uma v2 do recibo
    // que trocou um campo; o dado da v1 (válido na época) não passa e é descartado.
    const v2 = defineTemplate({
      meta: { ...recibo.meta, version: 2 },
      fields: [
        ...recibo.fields.filter((f) => f.name !== 'description'),
        textField({ name: 'reference', label: 'Referência', maxLength: 300 }),
      ],
      render: async () => new Uint8Array(),
    });
    const storage = new FakeStorage();
    saveHandoff(storage, 'recibo', STORED.recibo, NOW);

    const result = toFormValues(
      v2.fields.map((f) => f.meta),
      v2.schema,
      takeHandoff(storage, 'recibo', NOW),
    );

    expect(result).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('a saída tem só os campos do formulário, nunca chaves vindas do storage', async () => {
    const { fields } = await formOf('recibo');

    const { result } = await receive(payload(STORED.recibo));

    expect(Object.keys(result ?? {}).sort()).toEqual(fields.map((f) => f.name).sort());
  });
});

describe('takeHandoff: validade de 2 minutos', () => {
  it.each([
    ['gravado agora', 0, true],
    ['no limite', HANDOFF_MAX_AGE_MS, true],
    ['1 ms depois do limite', HANDOFF_MAX_AGE_MS + 1, false],
    ['uma hora depois', 60 * 60 * 1000, false],
    ['"do futuro" (relógio mexido)', -1, false],
  ])('%s → %s, e a chave some', (_, age, accepted) => {
    const storage = new FakeStorage();
    saveHandoff(storage, 'recibo', { a: 1 }, NOW);

    const result = takeHandoff(storage, 'recibo', NOW + age);

    expect(result).toEqual(accepted ? { a: 1 } : null);
    expect(storage.items.size).toBe(0);
  });

  it.each([
    ['sem savedAt', { templateId: 'recibo', values: {} }],
    ['savedAt texto', { templateId: 'recibo', savedAt: String(NOW), values: {} }],
    ['savedAt null', { templateId: 'recibo', savedAt: null, values: {} }],
  ])('%s → null', (_, payload) => {
    const storage = new FakeStorage();
    storage.setItem(HANDOFF_KEY, JSON.stringify(payload));
    expect(takeHandoff(storage, 'recibo', NOW)).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('discardHandoff apaga só a chave do "Corrigir dados" e não lança com storage bloqueado', () => {
    const storage = new FakeStorage();
    storage.setItem('outra', 'x');
    saveHandoff(storage, 'recibo', {}, NOW);

    discardHandoff(storage);

    expect([...storage.items.keys()]).toEqual(['outra']);
    expect(() => discardHandoff(new BlockedStorage())).not.toThrow();
  });
});

describe('createHandoffFill: o efeito do formulário sem React', () => {
  it('lê o storage uma vez só, mesmo com o efeito rodando duas vezes (StrictMode)', async () => {
    const { fields, schema } = await formOf('recibo');
    let reads = 0;
    const fill = createHandoffFill(() => {
      reads++;
      return STORED.recibo;
    });

    fill.begin();
    fill.begin(); // segundo efeito: não lê de novo

    expect(reads).toBe(1);
    expect(fill.complete(fields, schema)?.amount).toBe('1.234,50');
  });

  it('primeiro efeito cancelado antes do schema: o segundo ainda preenche', async () => {
    const { fields, schema } = await formOf('recibo');
    const fill = createHandoffFill(() => STORED.recibo);

    fill.begin(); // efeito 1 (cancelado: nunca chama complete)
    fill.begin(); // efeito 2

    expect(fill.complete(fields, schema)).not.toBeNull();
  });

  it('preenche uma vez só: o segundo complete devolve null', async () => {
    const { fields, schema } = await formOf('recibo');
    const fill = createHandoffFill(() => STORED.recibo);
    fill.begin();

    expect(fill.complete(fields, schema)).not.toBeNull();
    expect(fill.complete(fields, schema)).toBeNull();
  });

  it('schema não carregou (null): não preenche e descarta', async () => {
    const { fields, schema } = await formOf('recibo');
    const fill = createHandoffFill(() => STORED.recibo);
    fill.begin();

    expect(fill.complete(fields, null)).toBeNull();
    expect(fill.complete(fields, schema)).toBeNull();
  });

  it('nada no storage ou dado inválido → null', async () => {
    const { fields, schema } = await formOf('recibo');
    const vazio = createHandoffFill(() => null);
    vazio.begin();
    const invalido = createHandoffFill(() => ({ ...STORED.recibo, amount: -1 }));
    invalido.begin();

    expect(vazio.complete(fields, schema)).toBeNull();
    expect(invalido.complete(fields, schema)).toBeNull();
  });

  it('complete sem begin → null (sem ler nada)', async () => {
    const { fields, schema } = await formOf('recibo');
    let reads = 0;
    const fill = createHandoffFill(() => {
      reads++;
      return STORED.recibo;
    });

    expect(fill.complete(fields, schema)).toBeNull();
    expect(reads).toBe(0);
  });
});

describe('fillIfEmpty', () => {
  const filled = { a: 'novo', b: 'novo' };

  it('formulário vazio (ou só espaços) → preenche', () => {
    expect(fillIfEmpty({ a: '', b: '  ' }, filled)).toBe(filled);
  });

  it('a pessoa já digitou algo → mantém o que ela escreveu', () => {
    const current = { a: 'Fulano', b: '' };
    expect(fillIfEmpty(current, filled)).toBe(current);
  });

  it('nada para preencher → mantém', () => {
    const current = { a: '', b: '' };
    expect(fillIfEmpty(current, null)).toBe(current);
  });
});
