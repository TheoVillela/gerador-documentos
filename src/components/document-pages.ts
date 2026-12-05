/**
 * Registro de documentos → páginas estáticas (`/recibo`, `/contrato-de-aluguel`...).
 * Documento novo registrado ganha página sem tocar no núcleo.
 * Roda só no build (o registro traz o render/pdf-lib): nada daqui vai para o navegador,
 * a não ser as props serializáveis.
 */
import { formatBrl } from '../domain/format/br';
import type { DocumentTemplate } from '../domain/templates';
import type { FieldMeta } from '../domain/validation/fields';
import { FAQ_MAX, FAQ_MIN, type DocumentPageContent } from '../templates/pages';

/** Caminhos que já têm página própria: um documento com esse id esconderia a página. */
export const RESERVED_SLUGS: readonly string[] = [
  'api',
  'pedido',
  'privacidade',
  'termos',
  'index',
  '_astro',
  // Endpoints estáticos de SEO (src/pages/sitemap.xml.ts e robots.txt.ts).
  'sitemap.xml',
  'robots.txt',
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

/** Props da página `/[doc]`: os dados do documento + o texto de SEO dele. */
export interface DocumentPageWithContent extends DocumentPageProps {
  content: DocumentPageContent;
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

const blank = (s: string) => s.trim() === '';

/** Lança se faltar texto: o build quebra em vez de publicar uma seção vazia. */
function assertContent(content: DocumentPageContent): void {
  const id = content.templateId;
  const texts = [
    content.intro,
    ...content.purpose,
    ...content.whenToUse,
    ...content.youWillNeed,
    ...content.faq.flatMap((f) => [f.question, f.answer]),
  ];
  if (
    content.purpose.length === 0 ||
    content.whenToUse.length === 0 ||
    content.youWillNeed.length === 0 ||
    texts.some(blank)
  ) {
    throw new Error(`Empty page content: ${id}`);
  }
  if (content.faq.length < FAQ_MIN || content.faq.length > FAQ_MAX) {
    throw new Error(`Page FAQ must have ${FAQ_MIN} to ${FAQ_MAX} questions: ${id}`);
  }
}

/**
 * Formato do `getStaticPaths` do Astro. Lança no build se um id colidir com outra
 * página ou se repetir (o registro já entrega uma versão por id; isto é a rede de
 * segurança caso alguém passe outra lista), se um documento não tiver texto de SEO
 * ou se houver texto de um documento que não existe.
 */
export function documentPaths(
  templates: readonly DocumentTemplate[],
  contents: readonly DocumentPageContent[],
) {
  const contentById = new Map<string, DocumentPageContent>();
  for (const content of contents) {
    if (contentById.has(content.templateId)) {
      throw new Error(`Duplicate page content: ${content.templateId}`);
    }
    assertContent(content);
    contentById.set(content.templateId, content);
  }

  const seen = new Set<string>();
  const paths = templates.map((template) => {
    const { id } = template.meta;
    if (RESERVED_SLUGS.includes(id)) {
      throw new Error(`Template id collides with a page: ${id}`);
    }
    if (seen.has(id)) throw new Error(`Duplicate template page: ${id}`);
    seen.add(id);
    const content = contentById.get(id);
    if (!content) throw new Error(`Missing page content for template: ${id}`);
    const props: DocumentPageWithContent = { ...documentPageProps(template), content };
    return { params: { doc: id }, props };
  });

  for (const id of contentById.keys()) {
    if (!seen.has(id)) throw new Error(`Page content without template: ${id}`);
  }
  return paths;
}
