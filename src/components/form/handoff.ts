/**
 * "Corrigir dados": a tela do pedido passa os dados gravados para o formulário do
 * documento pelo `sessionStorage` da aba (some quando a aba fecha; nunca `localStorage`,
 * que fica no disco sem prazo). Uma chave só, lida e APAGADA na hora pelo formulário.
 *
 * O que vem do storage é entrada não confiável (outra aba do mesmo site, extensão, dado
 * velho): o formulário confere o documento e valida com o MESMO schema do servidor
 * antes de preencher. Qualquer coisa fora disso é descartada em silêncio.
 * Sem DOM: o storage entra por parâmetro, para testar com um falso.
 */
import type { z } from 'zod';
import type { FieldMeta } from '../../domain/validation/fields';
import { maskFor } from './mask';
import { centsToMoneyInput } from './money';

export const HANDOFF_KEY = 'docgen:corrigir-dados';

/** Bem acima do maior formulário (o corpo do pedido é cortado em 16 KB no servidor). */
const MAX_HANDOFF_CHARS = 64 * 1024;

export type HandoffStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Validade do que foi gravado: o clique em "Corrigir dados" abre o formulário na hora.
 * Passou disso, a navegação não aconteceu (ou a pessoa voltou depois): o dado é
 * descartado, para não preencher um formulário aberto muito tempo depois.
 */
export const HANDOFF_MAX_AGE_MS = 2 * 60 * 1000;

/**
 * Grava para o formulário do documento ler. `now` (ms, `Date.now()`) vira `savedAt`.
 * `false` se o storage recusar (modo privado, cota).
 */
export function saveHandoff(
  storage: HandoffStorage,
  templateId: string,
  values: Readonly<Record<string, unknown>>,
  now: number,
): boolean {
  try {
    storage.setItem(HANDOFF_KEY, JSON.stringify({ templateId, savedAt: now, values }));
    return true;
  } catch {
    return false;
  }
}

/** Apaga sem ler (a tela do pedido, ao abrir, limpa o que tenha sobrado na aba). */
export function discardHandoff(storage: HandoffStorage): void {
  try {
    storage.removeItem(HANDOFF_KEY);
  } catch {
    // Storage bloqueado: não há o que apagar.
  }
}

/**
 * Lê e apaga (sempre, mesmo se inválido, velho ou de outro documento: dado pessoal não
 * fica esquecido na aba). Devolve os valores crus só se forem deste documento e tiverem
 * sido gravados há no máximo `HANDOFF_MAX_AGE_MS` (relógio `now` em ms, por parâmetro).
 */
export function takeHandoff(storage: HandoffStorage, templateId: string, now: number): unknown {
  let raw: string | null;
  try {
    raw = storage.getItem(HANDOFF_KEY);
    storage.removeItem(HANDOFF_KEY);
  } catch {
    return null;
  }
  if (raw === null || raw.length > MAX_HANDOFF_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  // Só propriedades próprias: nada herdado do protótipo conta como "deste documento".
  const own = (key: string): unknown => Object.getOwnPropertyDescriptor(parsed, key)?.value;
  if (own('templateId') !== templateId) return null;
  const savedAt = own('savedAt');
  if (typeof savedAt !== 'number' || !Number.isFinite(savedAt)) return null;
  const age = now - savedAt;
  // Idade negativa: relógio mexido ou dado forjado. Descarta também.
  if (age < 0 || age > HANDOFF_MAX_AGE_MS) return null;
  return own('values') ?? null;
}

/**
 * Passagem do "Corrigir dados" para o formulário, sem React (testável):
 * - `begin()` no início do efeito: lê (e apaga) o storage UMA vez só, mesmo que o efeito
 *   rode de novo (StrictMode) ou seja cancelado antes de o schema carregar;
 * - `complete(fields, schema)` quando o schema carrega: devolve os textos para preencher
 *   (uma vez só; depois, sempre `null`). Sem schema ou dado inválido → `null`.
 */
export function createHandoffFill(read: () => unknown) {
  let state: { pending: unknown } | null = null;
  return {
    begin(): void {
      state ??= { pending: read() };
    },
    complete(
      fields: readonly FieldMeta[],
      schema: z.ZodType | null,
    ): Record<string, string> | null {
      if (!state) return null;
      const pending = state.pending;
      state.pending = null;
      if (!schema || pending === null || pending === undefined) return null;
      return toFormValues(fields, schema, pending);
    },
  };
}

/**
 * Preenche só se a pessoa ainda não digitou nada (todos os campos vazios): o schema
 * carrega depois da montagem e não pode apagar o que ela já começou a escrever.
 */
export function fillIfEmpty(
  current: Record<string, string>,
  filled: Record<string, string> | null,
): Record<string, string> {
  if (!filled) return current;
  const empty = Object.values(current).every((v) => v.trim() === '');
  return empty ? filled : current;
}

/**
 * Dados validados → textos do formulário (o inverso de `toFormData`).
 * Valida com o schema do documento (o mesmo do servidor); inválido → `null`.
 * Dinheiro vira "1.234,50"; CPF/CNPJ/CEP ganham a máscara; data fica "AAAA-MM-DD"
 * (o formato do `<input type="date">`); select fica com o `value` da opção.
 */
export function toFormValues(
  fields: readonly FieldMeta[],
  schema: z.ZodType,
  input: unknown,
): Record<string, string> | null {
  const result = schema.safeParse(input);
  if (!result.success) return null;
  const data: unknown = result.data;
  if (typeof data !== 'object' || data === null) return null;
  const out: Record<string, string> = {};
  for (const field of fields) {
    // Só propriedade própria (sem `as`): opcional ausente chamado "constructor" vira ''.
    const value: unknown = Object.getOwnPropertyDescriptor(data, field.name)?.value;
    out[field.name] = toText(field, value);
  }
  return out;
}

function toText(field: FieldMeta, value: unknown): string {
  if (value === undefined || value === null) return '';
  if (field.kind === 'money') return typeof value === 'number' ? centsToMoneyInput(value) : '';
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return '';
  const mask = maskFor(field);
  return mask ? mask(value) : value;
}
