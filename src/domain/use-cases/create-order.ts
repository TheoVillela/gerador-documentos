/**
 * Caso de uso: criar um pedido a partir do formulário.
 * Puro (só portas): a rota HTTP traduz o resultado em status e JSON.
 */
import type { z } from 'zod';
import { newDraftOrder } from '../orders';
import type { CaptchaVerifier, Clock, OrderRepository } from '../ports';
import type { TemplateCatalog } from '../templates';
import { generateToken, hashToken } from '../token';

export interface CreateOrderInput {
  templateId: string;
  /** Corpo do formulário como chegou (ainda não confiável). */
  formData: unknown;
  captchaToken: string;
  remoteIp: string | null;
}

export interface CreateOrderDeps {
  orders: OrderRepository;
  templates: TemplateCatalog;
  captcha: CaptchaVerifier;
  clock: Clock;
}

/** Erro de um campo do formulário, para a tela mostrar ao lado do campo. */
export interface FieldError {
  path: string;
  message: string;
}

export type CreateOrderResult =
  /** `token` é devolvido UMA vez: no banco fica só o hash. */
  | { ok: true; orderId: string; token: string; templateId: string; templateVersion: number }
  | { ok: false; error: 'unknown_template' | 'captcha_failed' | 'captcha_unavailable' }
  | { ok: false; error: 'invalid_form'; fields: FieldError[] };

/**
 * Ordem das checagens:
 * 1. template existe (barato);
 * 2. formulário válido: antes do captcha, porque o token do Turnstile é de uso
 *    único. Se o captcha viesse primeiro, cada erro de digitação gastaria um token.
 *    Validar primeiro não revela nada: as regras do formulário são públicas;
 * 3. captcha (chamada externa);
 * 4. grava o pedido `draft` com os dados NORMALIZADOS (saída do schema), nunca o corpo bruto.
 */
export async function createOrder(
  input: CreateOrderInput,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult> {
  const template = deps.templates.latest(input.templateId);
  if (!template) return { ok: false, error: 'unknown_template' };

  const parsed = template.schema.safeParse(input.formData);
  if (!parsed.success) {
    const known = new Set(template.fields.map((f) => f.name));
    return { ok: false, error: 'invalid_form', fields: fieldErrors(parsed.error, known) };
  }

  const captcha = await deps.captcha.verify(input.captchaToken, input.remoteIp);
  if (captcha === 'unavailable') return { ok: false, error: 'captcha_unavailable' };
  if (captcha !== 'ok') return { ok: false, error: 'captcha_failed' };

  const token = generateToken();
  const order = newDraftOrder({
    id: crypto.randomUUID(),
    tokenHash: await hashToken(token),
    templateId: template.meta.id,
    templateVersion: template.meta.version,
    formData: parsed.data,
    email: null, // e-mail só no checkout (T12): quem desiste na prévia não deixa e-mail
    priceCents: template.meta.priceCents,
    now: deps.clock.now(),
  });
  await deps.orders.create(order);
  return {
    ok: true,
    orderId: order.id,
    token,
    templateId: order.templateId,
    templateVersion: order.templateVersion,
  };
}

/**
 * Só erros de campos conhecidos, um por campo (o primeiro).
 * Chave desconhecida (`unrecognized_keys`) fica de fora: o Zod repete o NOME da
 * chave, que pode ser dado pessoal colado no lugar errado. A tela recebe só o código.
 */
function fieldErrors(error: z.ZodError, known: ReadonlySet<string>): FieldError[] {
  const out = new Map<string, string>();
  for (const issue of error.issues) {
    const [first] = issue.path;
    if (typeof first !== 'string' || !known.has(first) || out.has(first)) continue;
    out.set(first, issue.message);
  }
  return [...out].map(([path, message]) => ({ path, message }));
}
