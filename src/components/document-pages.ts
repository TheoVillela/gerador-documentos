/**
 * Registro de documentos → páginas estáticas (`/recibo`, `/contrato-de-aluguel`...).
 * Documento novo registrado ganha página sem tocar no núcleo.
 * Roda só no build (o registro traz o render/pdf-lib): nada daqui vai para o navegador,
 * a não ser as props serializáveis.
 */
import { formatBrl } from '../domain/format/br';
import type { DocumentTemplate } from '../domain/templates';
import type { FieldMeta } from '../domain/validation/fields';

/** Caminhos que já têm página própria: um documento com esse id esconderia a página. */
export const RESERVED_SLUGS: readonly string[] = [
  'api',
  'pedido',
  'privacidade',
  'termos',
  'index',
  '_astro',
];

export interface DocumentPageProps {
  id: string;
  name: string;
  description: string;
  priceLabel: string;
  /** Só metadados (dados puros): é o que vai como props para a ilha React. */
  fields: FieldMeta[];
  seoTitle: string;
  seoDescription: string;
}

const lowerFirst = (s: string) => s.charAt(0).toLocaleLowerCase('pt-BR') + s.slice(1);

export function documentPageProps(template: DocumentTemplate): DocumentPageProps {
  const { id, name, description, priceCents } = template.meta;
  return {
    id,
    name,
    description,
    priceLabel: formatBrl(priceCents),
    fields: template.fields.map((f) => f.meta),
    seoTitle: `Modelo de ${lowerFirst(name)}: preencha online e baixe em PDF | DocGen`,
    seoDescription: `${description} Preencha online, veja a prévia grátis e baixe o PDF. Sem cadastro.`,
  };
}

/**
 * Formato do `getStaticPaths` do Astro. Lança no build se um id colidir com outra
 * página ou se repetir (o registro já entrega uma versão por id; isto é a rede de
 * segurança caso alguém passe outra lista).
 */
export function documentPaths(templates: readonly DocumentTemplate[]) {
  const seen = new Set<string>();
  return templates.map((template) => {
    const { id } = template.meta;
    if (RESERVED_SLUGS.includes(id)) {
      throw new Error(`Template id collides with a page: ${id}`);
    }
    if (seen.has(id)) throw new Error(`Duplicate template page: ${id}`);
    seen.add(id);
    return { params: { doc: id }, props: documentPageProps(template) };
  });
}
