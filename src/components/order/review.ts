/**
 * "Confira seus dados" na tela da prévia: lê `GET /api/orders/current/data` e desenha
 * as seções como listas de definição (`<dl>`), SÓ com `textContent` (nunca HTML: o
 * texto é o que a pessoa digitou). A resposta é conferida campo a campo; fora do
 * formato, a tela mostra um aviso em vez de dados pela metade.
 */
export interface ReviewItemView {
  label: string;
  value: string;
}

export interface ReviewSectionView {
  label: string | null;
  items: ReviewItemView[];
}

export interface ReviewView {
  templateId: string;
  sections: ReviewSectionView[];
  /**
   * Para o "Corrigir dados": vai como está; quem valida é o formulário do documento.
   * `null` quando a API não manda (fora de `draft`).
   */
  values: Record<string, unknown> | null;
}

/** Corpo da rota → visão da tela; `null` se vier fora do formato. */
export function parseOrderReview(body: unknown): ReviewView | null {
  if (!isRecord(body)) return null;
  const { templateId, sections, values } = body;
  if (typeof templateId !== 'string' || !Array.isArray(sections)) return null;
  // Ausente é normal (fora de `draft`); presente, tem de ser objeto.
  if (values !== undefined && !isRecord(values)) return null;
  const out: ReviewSectionView[] = [];
  for (const section of sections) {
    if (!isRecord(section) || !Array.isArray(section.items)) return null;
    const { label } = section;
    if (label !== null && typeof label !== 'string') return null;
    const items: ReviewItemView[] = [];
    for (const item of section.items) {
      if (!isRecord(item) || typeof item.label !== 'string' || typeof item.value !== 'string') {
        return null;
      }
      items.push({ label: item.label, value: item.value });
    }
    out.push({ label, items });
  }
  return { templateId, sections: out, values: values ?? null };
}

/**
 * `appendChild`, não `append`: os tipos do Workers redefinem `Element.append` (HTMLRewriter)
 * e o compilador recusa o `append` do DOM.
 *
 * Uma seção por bloco: título (`<h3>`, se a seção tem nome) + `<dl>` com um `<div>`
 * por campo (`<dt>` rótulo, `<dd>` valor). O `<div>` dentro do `<dl>` é válido no HTML
 * e mantém rótulo e valor juntos no layout. Devolve os blocos para `replaceChildren`.
 */
export function renderReviewSections(
  doc: Pick<Document, 'createElement'>,
  sections: readonly ReviewSectionView[],
): HTMLElement[] {
  return sections.map((section) => {
    const block = doc.createElement('div');
    block.className = 'order__review-section';
    if (section.label !== null) {
      const title = doc.createElement('h3');
      title.textContent = section.label;
      block.appendChild(title);
    }
    const list = doc.createElement('dl');
    for (const item of section.items) {
      const row = doc.createElement('div');
      const term = doc.createElement('dt');
      term.textContent = item.label;
      const value = doc.createElement('dd');
      value.textContent = item.value;
      row.appendChild(term);
      row.appendChild(value);
      list.appendChild(row);
    }
    block.appendChild(list);
    return block;
  });
}

/**
 * Clique que de fato navega na mesma aba: botão principal, sem Ctrl/Cmd/Shift/Alt.
 * Abrir em outra aba ou janela não pode deixar dados gravados nesta (ninguém os leria).
 */
export function isPlainPrimaryClick(event: {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
