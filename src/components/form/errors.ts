/**
 * Erros do formulário: validação local (o mesmo schema e a mesma função de erros
 * do servidor) e tradução das respostas da API em mensagens para a tela.
 */
import type { z } from 'zod';
import { fieldErrors } from '../../domain/validation/field-errors';

/** Nome do campo → mensagem (um erro por campo). */
export type FieldErrorMap = Readonly<Record<string, string>>;

/** Valida o `formData` e devolve um erro por campo, igual ao 422 do servidor. */
export function validateForm(
  schema: z.ZodType,
  known: ReadonlySet<string>,
  formData: unknown,
): FieldErrorMap {
  const result = schema.safeParse(formData);
  if (result.success) return {};
  return Object.fromEntries(fieldErrors(result.error, known).map((e) => [e.path, e.message]));
}

/**
 * Lê `{ error: 'invalid_form', fields: [{ path, message }] }` do 422.
 * Só campos conhecidos e mensagens em texto: a resposta não é confiável para virar
 * HTML (o React escapa o texto, mas um campo inventado nem aparece).
 */
export function serverFieldErrors(body: unknown, known: ReadonlySet<string>): FieldErrorMap {
  if (!isRecord(body) || body.error !== 'invalid_form' || !Array.isArray(body.fields)) return {};
  const out: Record<string, string> = {};
  for (const item of body.fields) {
    if (!isRecord(item)) continue;
    const { path, message } = item;
    if (typeof path !== 'string' || typeof message !== 'string') continue;
    if (!known.has(path) || Object.hasOwn(out, path)) continue;
    out[path] = message;
  }
  return out;
}

export const SUBMIT_MESSAGES = {
  captchaMissing: 'Confirme a verificação "não sou um robô" antes de continuar.',
  captchaFailed: 'Não conseguimos confirmar que você não é um robô. Tente de novo.',
  unavailable: 'O serviço está instável agora. Tente de novo em instantes.',
  network: 'Não foi possível enviar. Confira sua conexão e tente de novo.',
  generic: 'Algo deu errado ao criar o seu documento. Tente de novo em instantes.',
} as const;

export type SubmitOutcome =
  | { kind: 'created'; token: string }
  | { kind: 'invalid'; fields: FieldErrorMap }
  /** `resetCaptcha`: o token do Turnstile pode ter sido gasto (é de uso único). */
  | { kind: 'error'; message: string; resetCaptcha: boolean };

/**
 * Resposta do `POST /api/orders` → o que a tela faz. Só `{ token }` com formato
 * válido conta como sucesso. No 422 de formulário o captcha nem foi conferido
 * (o servidor valida antes), então o token continua bom.
 */
export function interpretCreateOrderResponse(
  status: number,
  body: unknown,
  known: ReadonlySet<string>,
  isValidToken: (token: string) => boolean,
): SubmitOutcome {
  if (status === 201 && isRecord(body) && typeof body.token === 'string') {
    if (isValidToken(body.token)) return { kind: 'created', token: body.token };
    return { kind: 'error', message: SUBMIT_MESSAGES.generic, resetCaptcha: true };
  }
  if (status === 422 && isRecord(body) && body.error === 'invalid_form') {
    const fields = serverFieldErrors(body, known);
    if (Object.keys(fields).length > 0) return { kind: 'invalid', fields };
    return { kind: 'error', message: SUBMIT_MESSAGES.generic, resetCaptcha: false };
  }
  if (status === 403 && isRecord(body) && body.error === 'captcha_failed') {
    return { kind: 'error', message: SUBMIT_MESSAGES.captchaFailed, resetCaptcha: true };
  }
  if (status === 503) {
    return { kind: 'error', message: SUBMIT_MESSAGES.unavailable, resetCaptcha: true };
  }
  return { kind: 'error', message: SUBMIT_MESSAGES.generic, resetCaptcha: true };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
