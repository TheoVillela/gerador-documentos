/**
 * Erros de validação → um erro por campo, para a tela mostrar ao lado do campo.
 * Usado no servidor (resposta 422) e no navegador (validação antes de enviar):
 * o mesmo código garante que a pessoa vê a mesma mensagem nos dois lados.
 */
import type { z } from 'zod';

export interface FieldError {
  path: string;
  message: string;
}

/**
 * Só erros de campos conhecidos, um por campo (o primeiro).
 * Chave desconhecida (`unrecognized_keys`) fica de fora: o Zod repete o NOME da
 * chave, que pode ser dado pessoal colado no lugar errado. A tela recebe só o código.
 */
export function fieldErrors(error: z.ZodError, known: ReadonlySet<string>): FieldError[] {
  const out = new Map<string, string>();
  for (const issue of error.issues) {
    const [first] = issue.path;
    if (typeof first !== 'string' || !known.has(first) || out.has(first)) continue;
    out.set(first, issue.message);
  }
  return [...out].map(([path, message]) => ({ path, message }));
}
