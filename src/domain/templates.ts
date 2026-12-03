/**
 * Contrato de um documento. Cada documento é uma pasta em src/templates e se
 * declara com `defineTemplate`; o núcleo (pedido, pagamento, entrega) só conhece
 * `DocumentTemplate`, nunca um documento específico (open/closed).
 */
import type { z } from 'zod';
import { schemaFromFields, type Field, type FormData } from './validation/fields';

export interface TemplateMeta {
  /** Slug do documento, também usado na URL da página (ex.: "recibo"). */
  id: string;
  /** Sobe a cada mudança no texto ou nos campos. O pedido guarda a versão que comprou. */
  version: number;
  name: string;
  description: string;
  /** Preço em centavos (mínimo 1: não existe documento grátis no fluxo de pagamento). */
  priceCents: number;
}

export interface RenderOptions {
  /** `true` na prévia; `false` no PDF final, depois do pagamento. */
  watermark: boolean;
  /**
   * Data de criação gravada no PDF. Vem do `Clock` de quem chama (prévia: agora;
   * PDF final: o momento da entrega), nunca de `new Date()` dentro do template.
   */
  createdAt: Date;
}

/** O que o núcleo enxerga de um documento. */
export interface DocumentTemplate {
  meta: TemplateMeta;
  /** Metadados dos campos, na ordem do formulário. */
  fields: readonly Field[];
  /**
   * Valida e normaliza o formulário. Sempre gerado de `fields` (+ `check`):
   * não existe como um documento declarar campos e validar outros.
   */
  schema: z.ZodType<Record<string, unknown>>;
  /**
   * Valida `input` com o `schema` e só então desenha o PDF. É o ÚNICO caminho
   * até o `render`: dado não validado nunca chega ao PDF (nem num pedido antigo,
   * que é revalidado com o schema da versão que comprou). Lança `ZodError` se inválido.
   */
  generate(input: unknown, options: RenderOptions): Promise<Uint8Array>;
}

/**
 * O que os casos de uso precisam do registro de documentos (src/templates).
 * Interface aqui para o domínio não depender da pasta de templates.
 */
export interface TemplateCatalog {
  /** Última versão (pedidos novos). */
  latest(id: string): DocumentTemplate | null;
  /** Versão exata (pedido antigo gera com a versão que comprou). */
  get(id: string, version: number): DocumentTemplate | null;
}

/** O que cada documento declara na sua pasta. */
export interface TemplateDefinition<F extends readonly Field[]> {
  meta: TemplateMeta;
  fields: F;
  /**
   * Regras entre campos (ex.: data final depois da inicial). Reporte com
   * `ctx.addIssue({ code: 'custom', path: ['campo'], message })` para o erro
   * aparecer no campo certo do formulário.
   */
  check?: (data: FormData<F>, ctx: z.RefinementCtx) => void;
  /** Desenha o PDF a partir dos dados JÁ validados (nunca é chamado com dado cru). */
  render(data: FormData<F>, options: RenderOptions): Promise<Uint8Array>;
}

export function defineTemplate<const F extends readonly Field[]>(
  definition: TemplateDefinition<F>,
): DocumentTemplate {
  const base = schemaFromFields(definition.fields);
  const schema = definition.check ? base.superRefine(definition.check) : base;
  return {
    meta: definition.meta,
    fields: definition.fields,
    schema,
    async generate(input, options) {
      const data = schema.parse(input) as FormData<F>;
      return definition.render(data, options);
    },
  };
}
