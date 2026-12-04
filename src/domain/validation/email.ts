/**
 * E-mail do checkout: para onde vai o link do PDF (e o Mercado Pago exige um `payer.email`).
 * Dado pessoal: nunca vai para log nem volta na resposta.
 */
import { z } from 'zod';

/** Limite prático de um endereço (RFC 5321: caminho de 256 menos os `<>`). */
export const MAX_EMAIL_LENGTH = 254;

/**
 * - `trim` antes de medir e validar (o celular costuma pôr espaço no fim);
 * - formato pelo `z.email()` do Zod (regex conservadora, sem retrocesso catastrófico);
 * - domínio em minúsculas (não diferencia); a parte local fica como veio, porque a
 *   RFC deixa o servidor de e-mail decidir se ela diferencia maiúsculas.
 */
export const emailSchema = z
  .string()
  .trim()
  .max(MAX_EMAIL_LENGTH)
  .pipe(z.email())
  .transform((value) => {
    const at = value.lastIndexOf('@');
    return value.slice(0, at) + value.slice(at).toLowerCase();
  });

/** E-mail normalizado ou `null` se inválido. */
export function parseEmail(value: unknown): string | null {
  const result = emailSchema.safeParse(value);
  return result.success ? result.data : null;
}
