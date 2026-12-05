/**
 * Página /pedido: prévia, pagamento com Pix, espera da confirmação e download do PDF.
 *
 * O token fica SÓ nesta variável de módulo: sai da barra de endereço com
 * `history.replaceState` assim que é lido, não vai para log, console, storage nem
 * URL de terceiros, e segue para a API só no cabeçalho `Authorization`.
 * Consequência aceita: recarregar a página perde o pedido (o link por e-mail vem
 * com o pagamento).
 *
 * O Turnstile (Cloudflare) só é carregado quando a pessoa chega na etapa de pagamento,
 * DEPOIS do `replaceState`: nessa hora o token já não está na URL.
 */
import { formatBrl } from '../../domain/format/br';
import { initDelivery } from './delivery';
import { parseOrderSummary, parseTemplateDirectory, readTokenFromHash } from './fragment';
import { initPayment } from './payment';

let token: string | null = null;
let previewUrl: string | null = null;

export const VIEWS = [
  'loading',
  'not-found',
  'error',
  'content',
  'checkout',
  'pix',
  'preparing',
  'ready',
] as const;
export type View = (typeof VIEWS)[number];

export function initOrderPage(root: HTMLElement): void {
  token = readTokenFromHash(window.location.hash);
  // Tira o token da barra (e do histórico) mesmo se ele for inválido.
  if (window.location.hash) history.replaceState(null, '', window.location.pathname);

  const directory = parseTemplateDirectory(root.dataset.templates);
  const el = (id: string) => root.querySelector<HTMLElement>(`[data-el="${id}"]`);

  const show = (view: View, focus = true) => {
    for (const name of VIEWS) {
      const section = el(name);
      if (section) section.hidden = name !== view;
    }
    // Leva o foco ao conteúdo novo: leitor de tela anuncia, teclado continua dali.
    if (focus && view !== 'loading') el(view)?.querySelector<HTMLElement>('h1')?.focus();
  };

  const headers = () => ({ authorization: `Bearer ${token ?? ''}` });

  const delivery = initDelivery({ el, show, headers });

  initPayment({
    el,
    show,
    headers,
    siteKey: root.dataset.turnstileSiteKey ?? '',
    // Confirmado pelo webhook: a entrega confere se o PDF já está pronto.
    onPaid: () => delivery.open({ status: 'paid', expiresAt: null }),
    onEmail: (email) => delivery.setEmail(email),
  });

  const load = async () => {
    if (!token) {
      show('not-found');
      return;
    }
    show('loading');
    let summaryResponse: Response;
    try {
      summaryResponse = await fetch('/api/orders/current', {
        headers: headers(),
        cache: 'no-store',
      });
    } catch {
      show('error');
      return;
    }
    if (summaryResponse.status === 404) {
      show('not-found');
      return;
    }
    const summary = summaryResponse.ok
      ? parseOrderSummary(await summaryResponse.json().catch(() => null))
      : null;
    if (!summary) {
      show('error');
      return;
    }
    if (summary.status === 'expired') {
      show('not-found');
      return;
    }

    const doc = directory[summary.templateId];
    const docName = doc?.name ?? 'Documento';
    const price = formatBrl(summary.priceCents);
    for (const id of ['doc-name', 'pix-doc-name']) setText(el(id), docName);
    for (const id of ['price', 'pix-price']) setText(el(id), price);
    const fix = el('fix');
    if (fix instanceof HTMLAnchorElement) fix.href = doc?.path ?? '/';

    // Já pago: direto para o download (a prévia com marca d'água não serve mais).
    if (summary.status === 'paid' || summary.status === 'delivered') {
      delivery.open(summary);
      return;
    }
    show('content');
    await loadPreview(headers(), el);
  };

  el('retry')?.addEventListener('click', () => void load());
  void load();
}

async function loadPreview(
  headers: Record<string, string>,
  el: (id: string) => HTMLElement | null,
): Promise<void> {
  const status = el('preview-status');
  const frame = el('preview-frame');
  const open = el('preview-open');
  try {
    const response = await fetch('/api/orders/current/preview', { headers, cache: 'no-store' });
    if (!response.ok) throw new Error('preview_failed');
    const blob = await response.blob();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    // Blob local: o PDF não ganha URL pública nem passa por terceiros.
    previewUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
    if (frame instanceof HTMLIFrameElement) {
      frame.src = previewUrl;
      frame.hidden = false;
    }
    if (open instanceof HTMLAnchorElement) {
      open.href = previewUrl;
      open.hidden = false;
    }
    setText(status, '');
  } catch {
    setText(status, 'Não conseguimos gerar a prévia agora. Tente de novo em instantes.');
  }
}

function setText(node: HTMLElement | null, text: string) {
  if (node) node.textContent = text;
}
