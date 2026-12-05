import { formatBrl } from '../format/br';
/**
 * Campos de formulário: cada helper devolve, juntos, os METADADOS (para gerar o
 * formulário) e o SCHEMA Zod (para validar no navegador e no servidor). Como os
 * dois saem do mesmo lugar, formulário e validação não têm como divergir.
 *
 * Os metadados são dados puros (serializáveis): podem ir para o navegador.
 * Mensagens de erro em português, iguais no cliente e no servidor.
 * Erro de configuração (ex.: `min > max`) lança na definição: falha cedo, na subida.
 */
import { z } from 'zod';
import {
  firstDisallowedChar,
  formatIsoDateBr,
  isValidIsoDate,
  normalizeCep,
  normalizeText,
  parseCnpj,
  parseCpf,
} from './br';

interface BaseOptions<N extends string> {
  name: N;
  label: string;
  help?: string;
}

interface FieldMetaBase {
  name: string;
  label: string;
  help?: string;
  required: boolean;
  /**
   * Seção do formulário ("Quem pagou"), posta por `inGroup`. Só apresentação: o
   * schema, o `check` e o `render` nunca leem este campo, então mudar ou tirar
   * um grupo não muda a validação nem o PDF (e não pede versão nova do template).
   */
  group?: string;
}

/**
 * `mask`: modelo de máscara para o formulário. `0` = dígito, `A` = letra ou dígito
 * (CNPJ alfanumérico); os demais caracteres são literais. Ex.: "000.000.000-00".
 */
export type FieldMeta = FieldMetaBase &
  (
    | { kind: 'text'; maxLength: number }
    | { kind: 'textarea'; maxLength: number }
    | { kind: 'cpf'; mask: string }
    | { kind: 'cnpj'; mask: string }
    | { kind: 'cpfOrCnpj' }
    | { kind: 'cep'; mask: string }
    | { kind: 'money'; minCents: number; maxCents: number }
    | { kind: 'date'; min?: string; max?: string }
    | { kind: 'integer'; min: number; max: number }
    | { kind: 'select'; options: readonly { value: string; label: string }[] }
  );

export type FieldKind = FieldMeta['kind'];

/** `Omit` que preserva cada variante da união (o `Omit` comum junta tudo). */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type FieldSpec = DistributiveOmit<FieldMeta, keyof FieldMetaBase>;

export interface Field<N extends string = string, S extends z.ZodType = z.ZodType> {
  /** Igual a `meta.name`; fica aqui com o tipo literal para inferir o schema do documento. */
  name: N;
  /** Dados puros (serializáveis) para o formulário. */
  meta: FieldMeta;
  schema: S;
}

/** Limite padrão de valor: R$ 10.000.000,00. */
const DEFAULT_MAX_CENTS = 1_000_000_000;

/** Teto de tamanho ANTES de normalizar: barra entrada gigante antes de qualquer trabalho. */
const RAW_DOCUMENT_MAX = 64;
const rawTextMax = (maxLength: number) => maxLength * 4 + 64;

const MSG = {
  required: 'Campo obrigatório.',
  tooLong: (max: number) => `Use no máximo ${max} caracteres.`,
  newline: 'Este campo não aceita quebra de linha.',
  char: (char: string) => `Caractere não permitido: ${describeChar(char)}.`,
  cpf: 'CPF inválido.',
  cnpj: 'CNPJ inválido.',
  cpfOrCnpj: 'CPF ou CNPJ inválido.',
  cep: 'CEP inválido.',
  money: 'Valor inválido.',
  moneyMin: (min: number) => `O valor mínimo é ${formatBrl(min)}.`,
  moneyMax: (max: number) => `O valor máximo é ${formatBrl(max)}.`,
  date: 'Data inválida.',
  dateMin: (min: string) => `A data deve ser a partir de ${formatIsoDateBr(min)}.`,
  dateMax: (max: string) => `A data deve ser até ${formatIsoDateBr(max)}.`,
  integer: 'Use um número inteiro.',
  integerRange: (min: number, max: number) => `Use um número entre ${min} e ${max}.`,
  option: 'Escolha uma das opções.',
};

/** Caractere visível aparece entre aspas; invisível ou de controle, pelo código (U+200B). */
function describeChar(char: string): string {
  if (/^[\p{L}\p{N}\p{P}\p{S}]$/u.test(char)) return `"${char}"`;
  return `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Erro de tipo: "Campo obrigatório." se o valor não veio; senão, a mensagem do campo. */
function requiredOr(message: string) {
  return { error: (issue: { input?: unknown }) => (issue.input == null ? MSG.required : message) };
}

function assertRange(name: string, min: number, max: number) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    throw new Error(`Field ${name}: invalid range ${min}..${max}`);
  }
}

/** Todo campo nasce obrigatório; use `optional(campo)` para aceitar vazio. */
function makeField<N extends string, S extends z.ZodType>(
  options: BaseOptions<N>,
  meta: FieldSpec,
  schema: S,
): Field<N, S> {
  return {
    name: options.name,
    meta: {
      name: options.name,
      label: options.label,
      ...(options.help ? { help: options.help } : {}),
      required: true,
      ...meta,
    },
    schema,
  };
}

const isBlank = (v: unknown) => v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Campo opcional: vazio (`''`, só espaços, `null` ou ausente) vira `undefined`;
 * preenchido, valida igual ao obrigatório.
 */
export function optional<N extends string, S extends z.ZodType>(
  field: Field<N, S>,
): Field<N, z.ZodType<z.output<S> | undefined, unknown>> {
  return {
    name: field.name,
    meta: { ...field.meta, required: false },
    schema: z.preprocess((v) => (isBlank(v) ? undefined : v), field.schema.optional()),
  };
}

/**
 * Põe vários campos, em sequência, na mesma seção do formulário:
 * `[...inGroup('Quem pagou', [textField(...), cpfField(...)]), ...]`.
 * Um rótulo por bloco (e não uma opção em cada campo): o rótulo é escrito uma vez
 * só e o schema mostra visualmente onde cada seção começa e termina.
 * Devolve o mesmo tipo da lista (tupla), então `FormData` continua inferido campo a campo.
 */
export function inGroup<const F extends readonly Field[]>(label: string, fields: F): F {
  if (label.trim() === '' || label !== label.trim()) {
    throw new Error(`inGroup: invalid label "${label}"`);
  }
  if (fields.length === 0) throw new Error(`inGroup ${label}: no fields`);
  const grouped = fields.map((field) => {
    // Grupo dentro de grupo não existe: o de fora sobrescreveria o de dentro em silêncio.
    if (field.meta.group !== undefined) {
      throw new Error(`inGroup ${label}: field ${field.name} already in ${field.meta.group}`);
    }
    return { ...field, meta: { ...field.meta, group: label } };
  });
  // `map` devolve um array comum; os itens são os mesmos campos (só `meta.group` mudou),
  // então a tupla de entrada descreve a saída com exatidão.
  return grouped as unknown as F;
}

function textSchema(maxLength: number, multiline: boolean) {
  return z
    .string(MSG.required)
    .max(rawTextMax(maxLength), MSG.tooLong(maxLength))
    .transform(normalizeText)
    .pipe(
      z
        .string()
        .min(1, MSG.required)
        .max(maxLength, MSG.tooLong(maxLength))
        .superRefine((value, ctx) => {
          const char = firstDisallowedChar(value, multiline);
          if (char === null) return;
          ctx.addIssue({ code: 'custom', message: char === '\n' ? MSG.newline : MSG.char(char) });
        }),
    );
}

/**
 * Documento (CPF, CNPJ, CEP): `parse` valida e normaliza de uma vez (`null` = inválido).
 * O `pipe` faz a validação só rodar com o campo preenchido (senão a pessoa veria
 * "Campo obrigatório." e "CPF inválido." juntos).
 */
function documentSchema(parse: (v: string) => string | null, message: string) {
  return z
    .string(MSG.required)
    .max(RAW_DOCUMENT_MAX, message)
    .trim()
    .min(1, MSG.required)
    .pipe(
      z.string().transform((value, ctx) => {
        const parsed = parse(value);
        if (parsed === null) {
          ctx.addIssue({ code: 'custom', message });
          return z.NEVER;
        }
        return parsed;
      }),
    );
}

export function textField<const N extends string>(o: BaseOptions<N> & { maxLength: number }) {
  assertRange(o.name, 1, o.maxLength);
  return makeField(o, { kind: 'text', maxLength: o.maxLength }, textSchema(o.maxLength, false));
}

export function textareaField<const N extends string>(o: BaseOptions<N> & { maxLength: number }) {
  assertRange(o.name, 1, o.maxLength);
  return makeField(o, { kind: 'textarea', maxLength: o.maxLength }, textSchema(o.maxLength, true));
}

export function cpfField<const N extends string>(o: BaseOptions<N>) {
  return makeField(o, { kind: 'cpf', mask: '000.000.000-00' }, documentSchema(parseCpf, MSG.cpf));
}

export function cnpjField<const N extends string>(o: BaseOptions<N>) {
  return makeField(
    o,
    { kind: 'cnpj', mask: 'AA.AAA.AAA/AAAA-00' },
    documentSchema(parseCnpj, MSG.cnpj),
  );
}

/**
 * Pessoa física ou jurídica no mesmo campo (ex.: pagador de um recibo).
 * A saída tem 11 caracteres (CPF) ou 14 (CNPJ).
 */
export function cpfOrCnpjField<const N extends string>(o: BaseOptions<N>) {
  return makeField(
    o,
    { kind: 'cpfOrCnpj' },
    documentSchema((v) => parseCpf(v) ?? parseCnpj(v), MSG.cpfOrCnpj),
  );
}

export function cepField<const N extends string>(o: BaseOptions<N>) {
  return makeField(o, { kind: 'cep', mask: '00000-000' }, documentSchema(normalizeCep, MSG.cep));
}

/** Valor em centavos (inteiro). O formulário converte "1.234,56" com `parseBrlToCents`. */
export function moneyField<const N extends string>(
  o: BaseOptions<N> & { minCents?: number; maxCents?: number },
) {
  const minCents = o.minCents ?? 1;
  const maxCents = o.maxCents ?? DEFAULT_MAX_CENTS;
  assertRange(o.name, minCents, maxCents);
  return makeField(
    o,
    { kind: 'money', minCents, maxCents },
    z
      .number(requiredOr(MSG.money))
      .int(MSG.money)
      .min(minCents, MSG.moneyMin(minCents))
      .max(maxCents, MSG.moneyMax(maxCents)),
  );
}

/**
 * Data "AAAA-MM-DD"; `min`/`max` fixos no mesmo formato (comparação de texto funciona).
 * Limite relativo ("até hoje") não cabe aqui: use o `check` do template com o `Clock`.
 */
export function dateField<const N extends string>(
  o: BaseOptions<N> & { min?: string; max?: string },
) {
  const { min, max } = o;
  for (const limit of [min, max]) {
    if (limit !== undefined && !isValidIsoDate(limit)) {
      throw new Error(`dateField ${o.name}: invalid limit ${limit}`);
    }
  }
  if (min !== undefined && max !== undefined && min > max) {
    throw new Error(`dateField ${o.name}: min after max`);
  }
  let schema = z.string(MSG.required).refine(isValidIsoDate, MSG.date);
  if (min !== undefined) schema = schema.refine((v) => v >= min, MSG.dateMin(min));
  if (max !== undefined) schema = schema.refine((v) => v <= max, MSG.dateMax(max));
  return makeField(
    o,
    {
      kind: 'date',
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    },
    schema,
  );
}

export function integerField<const N extends string>(
  o: BaseOptions<N> & { min: number; max: number },
) {
  assertRange(o.name, o.min, o.max);
  return makeField(
    o,
    { kind: 'integer', min: o.min, max: o.max },
    z
      .number(requiredOr(MSG.integer))
      .int(MSG.integer)
      .min(o.min, MSG.integerRange(o.min, o.max))
      .max(o.max, MSG.integerRange(o.min, o.max)),
  );
}

export function selectField<const N extends string, const V extends string>(
  o: BaseOptions<N> & { options: readonly { value: V; label: string }[] },
) {
  const values = o.options.map((opt) => opt.value) as [V, ...V[]];
  if (values.length === 0) throw new Error(`selectField ${o.name}: no options`);
  if (new Set(values).size !== values.length) {
    throw new Error(`selectField ${o.name}: duplicate option values`);
  }
  return makeField(
    o,
    { kind: 'select', options: o.options },
    z.enum(values, requiredOr(MSG.option)),
  );
}

type ShapeOf<F extends readonly Field[]> = {
  [K in F[number] as K['name']]: K['schema'];
};

/**
 * Monta o schema do documento a partir da lista de campos.
 * `strict`: campos desconhecidos são recusados (nada de dados extras no pedido).
 */
export function schemaFromFields<const F extends readonly Field[]>(fields: F) {
  // Sem protótipo: um campo chamado "__proto__" vira chave, não troca o protótipo do objeto.
  const shape: Record<string, z.ZodType> = Object.create(null);
  for (const field of fields) {
    // `hasOwn`, não `in`: com `in`, um campo chamado "constructor" pareceria duplicado.
    if (Object.hasOwn(shape, field.name)) throw new Error(`Duplicate field name: ${field.name}`);
    shape[field.name] = field.schema;
  }
  return z.strictObject(shape as ShapeOf<F>);
}

/** Dados de um formulário já validados e normalizados. */
export type FormData<F extends readonly Field[]> = z.output<ReturnType<typeof schemaFromFields<F>>>;

/** Regras entre campos de um documento (ver `TemplateDefinition.check`). */
export type FormCheck<F extends readonly Field[]> = (
  data: FormData<F>,
  ctx: z.RefinementCtx,
) => void;

/**
 * Schema completo de um documento: campos + regras entre campos. Fonte ÚNICA usada
 * pelo servidor (`defineTemplate`) e pelo navegador (formulário), para as duas
 * validações nunca divergirem. Não importa nada de PDF: pode ir para o navegador.
 */
export function buildTemplateSchema<const F extends readonly Field[]>(
  fields: F,
  check?: FormCheck<F>,
): z.ZodType<FormData<F>> {
  const base = schemaFromFields(fields);
  return check ? base.superRefine(check) : base;
}
