import type { DocumentTemplate, TemplateCatalog } from '../domain/templates';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Implementa a porta `TemplateCatalog` do domínio (e lista, para as páginas). */
export interface TemplateRegistry extends TemplateCatalog {
  /** Todos os documentos, na última versão (para listar páginas). */
  list(): DocumentTemplate[];
  /** Última versão do documento (para pedidos novos). */
  latest(id: string): DocumentTemplate | null;
  /** Versão exata (para gerar o PDF de um pedido antigo com a versão que ele comprou). */
  get(id: string, version: number): DocumentTemplate | null;
}

/** Cria o registro e confere os metadados na subida (erro de programação → falha cedo). */
export function createRegistry(templates: readonly DocumentTemplate[]): TemplateRegistry {
  const byKey = new Map<string, DocumentTemplate>();
  const latestById = new Map<string, DocumentTemplate>();

  for (const t of templates) {
    const { id, version, priceCents } = t.meta;
    if (!SLUG.test(id)) throw new Error(`Invalid template id: ${id}`);
    if (!Number.isInteger(version) || version < 1) {
      throw new Error(`Invalid template version: ${id}@${version}`);
    }
    if (!Number.isInteger(priceCents) || priceCents < 1) {
      throw new Error(`Invalid template price: ${id}@${version}`);
    }
    const key = `${id}@${version}`;
    if (byKey.has(key)) throw new Error(`Duplicate template: ${key}`);
    byKey.set(key, t);

    const current = latestById.get(id);
    if (!current || current.meta.version < version) latestById.set(id, t);
  }

  return {
    list: () => [...latestById.values()],
    latest: (id) => latestById.get(id) ?? null,
    get: (id, version) => byKey.get(`${id}@${version}`) ?? null,
  };
}
