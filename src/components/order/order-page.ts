/**
 * Página /pedido: prévia, pagamento com Pix, espera da confirmação e download do PDF.
 *
 * O token fica SÓ nesta variável de módulo: sai da barra de endereço com
 * `history.replaceState` assim que é lido, não vai para log, console, storage nem
 * URL de terceiros, e segue para a API só no cabeçalho `Authorization`.
 * Consequência aceita: recarregar a página perde o pedido (o link por e-mail vem
 * com o pagamento).
 *
 * "Corrigir dados" (só em `draft`): grava os dados no `sessionStorage` (ver
 * ../form/handoff.ts) e abre a página do documento, que os lê e apaga. Some depois de
 * gerar o Pix, para ninguém corrigir os dados e pagar o Pix antigo com os velhos.
 * Para não deixar dado pessoal esquecido na aba: grava só no clique que navega aqui
 * mesmo, só com o documento conhecido, e esta página apaga a chave ao abrir.
 * Voltar pelo botão do navegador (bfcache) recarrega o pedido e, se houve clique em
 * "Corrigir dados", mostra um aviso neutro acima do "Pagar" (pague o pedido novo, se enviou).
 *
 * O Turnstile (Cloudflare) só é carregado quando a pessoa chega na etapa de pagamento,
 * DEPOIS do `replaceState`: nessa hora o token já não está na URL.
 */
import { formatBrl } from '../../domain/format/br';
import { discardHandoff, saveHandoff } from '../form/handoff';
import { initDelivery } from './delivery';
import { parseOrderSummary, parseTemplateDirectory, readTokenFromHash } from './fragment';
import { initPayment } from './payment';
import {
  isPlainPrimaryClick,
  parseOrderReview,
  renderReviewSections,
  type ReviewView,
} from './review';

let token: string | null = null;
let previewUrl: string | null = null;
/** Dados do "Confira seus dados": só em memória, até o "Corrigir dados" passá-los adiante. */
let review: ReviewView | null = null;
/**
 * A pessoa clicou em "Corrigir dados" nesta aba. Não garante que ela enviou a correção:
 * na volta, só um aviso neutro (o "Pagar" continua).
 */
let fixClicked = false;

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
  fixClicked = false;
  // Sobra de um "Corrigir dados" que não chegou ao formulário: apaga já.
  clearTabHandoff();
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
    // E-mail aceito = Pix gerado: daqui em diante não se corrige mais (ver o topo).
    onEmail: (email) => {
      delivery.setEmail(email);
      toggle(el('fix'), false);
    },
  });

  /** Página do documento do pedido atual; `null` se ele não está no diretório. */
  let fixTarget: { templateId: string } | null = null;

  // O link já leva à página do documento; aqui só se deixam os dados para ela preencher.
  el('fix')?.addEventListener('click', (event) => {
    if (!isPlainPrimaryClick(event)) return;
    // Sem os dados, sem página do documento (link cai em "/") ou de outro documento:
    // abre sem gravar nada.
    const values = review?.values;
    if (!values || !fixTarget || review?.templateId !== fixTarget.templateId) return;
    try {
      if (saveHandoff(window.sessionStorage, fixTarget.templateId, values, Date.now())) {
        fixClicked = true;
      }
    } catch {
      // Storage bloqueado: segue para o formulário vazio.
    }
  });

  // Volta pelo botão do navegador com a página congelada (bfcache): o pedido pode ter
  // mudado (pago em outra aba, vencido) e, se houve correção, este não é mais o atual.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    clearTabHandoff();
    void load();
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
    fixTarget = doc ? { templateId: summary.templateId } : null;
    // Só aparece depois que os dados chegam (loadReview), e só em `draft`.
    toggle(fix, false);
    toggle(el('fix-notice'), false);

    // Já pago: direto para o download (a prévia com marca d'água não serve mais).
    if (summary.status === 'paid' || summary.status === 'delivered') {
      delivery.open(summary);
      return;
    }
    show('content');
    // Pode ter enviado a correção (pedido novo) ou desistido: só avisa, sem esconder o "Pagar".
    toggle(el('fix-notice'), fixClicked);
    const [, reviewLoaded] = await Promise.all([
      loadPreview(headers(), el),
      loadReview(headers(), el),
    ]);
    // Documento fora do diretório: não há formulário para onde levar os dados.
    toggle(fix, reviewLoaded && summary.status === 'draft' && fixTarget !== null);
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

/** `true` se os dados chegaram e foram desenhados. */
async function loadReview(
  headers: Record<string, string>,
  el: (id: string) => HTMLElement | null,
): Promise<boolean> {
  review = null;
  const status = el('review-status');
  const list = el('review-list');
  setText(status, 'Carregando seus dados...');
  try {
    const response = await fetch('/api/orders/current/data', { headers, cache: 'no-store' });
    const view = response.ok ? parseOrderReview(await response.json().catch(() => null)) : null;
    if (!view) throw new Error('review_failed');
    review = view;
    list?.replaceChildren(...renderReviewSections(document, view.sections));
    setText(status, '');
    return true;
  } catch {
    list?.replaceChildren();
    setText(status, 'Não conseguimos carregar seus dados agora. Confira na prévia acima.');
    return false;
  }
}

function clearTabHandoff() {
  try {
    discardHandoff(window.sessionStorage);
  } catch {
    // Acessar o sessionStorage pode lançar (bloqueado): não há o que apagar.
  }
}

function toggle(node: HTMLElement | null, visible: boolean) {
  if (node) node.hidden = !visible;
}

function setText(node: HTMLElement | null, text: string) {
  if (node) node.textContent = text;
}
