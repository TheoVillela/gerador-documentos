/**
 * Schema de validação de cada documento NO NAVEGADOR, montado com os mesmos
 * `fields` + `check` do `schema.ts` do template (e o mesmo `buildTemplateSchema`
 * do servidor). Importa só os `schema.ts`: nada de `render.ts`/pdf-lib no bundle.
 * Um chunk por documento, carregado só na página dele.
 */
import type { z } from 'zod';
import { buildTemplateSchema, type Field, type FormData } from '../../domain/validation/fields';

interface TemplateSchemaModule {
  fields: readonly Field[];
  // Sintaxe de método de propósito: aceita o `check` tipado de cada documento.
  check?(data: FormData<readonly Field[]>, ctx: z.RefinementCtx): void;
}

const modules = import.meta.glob<TemplateSchemaModule>('../../templates/*/schema.ts');

const pathOf = (templateId: string) => `../../templates/${templateId}/schema.ts`;

/** Ids de documento que têm `schema.ts` (para o teste de cobertura do registro). */
export function clientSchemaIds(): string[] {
  return Object.keys(modules).map((path) => path.split('/').at(-2) ?? '');
}

/** `null` se o documento não tem `schema.ts` (não deveria acontecer: o teste confere). */
export async function loadClientSchema(templateId: string): Promise<z.ZodType | null> {
  const load = modules[pathOf(templateId)];
  if (!load) return null;
  const mod = await load();
  return buildTemplateSchema(mod.fields, mod.check);
}
