/**
 * Entrega na página /pedido: "Preparando o seu documento..." enquanto o PDF é gerado
 * (consultando `GET /api/orders/current`) e "Seu documento está pronto." com o botão
 * "Baixar PDF". "Pronto" só aparece com o pedido `delivered` ou depois de um download que
 * deu certo; se a espera chega no teto ainda `paid`, a tela continua em "Preparando" e
 * mostra ali o botão (o download gera o PDF se ainda faltar).
 *
 * O PDF é baixado com `fetch` + Bearer (o token nunca vai na URL) e entregue ao navegador
 * como `blob:` local, por um link temporário com `download`. O endereço do arquivo não
 * existe fora deste aparelho e não passa por terceiros.
 */
import {
  availableUntilText,
  DELIVERY_POLL_INTERVAL_MS,
  emailNoticeText,
  downloadFailure,
  filenameFromDisposition,
  shouldKeepWaitingForDelivery,
} from './download';
import { parseOrderSummary } from './fragment';
import type { View } from './order-page';

export interface DeliveryOptions {
  el: (id: string) => HTMLElement | null;
  show: (view: View, focus?: boolean) => void;
  /** Cabeçalho com o token do pedido (montado na hora: o token nunca fica guardado aqui). */
  headers: () => Record<string, string>;
}

export interface Delivery {
  /** Pedido pago: vai para "pronto" (`delivered`) ou "preparando" (`paid`, consulta até ficar pronto). */
  open(summary: { status: string; expiresAt: Date | null }): void;
  /** E-mail digitado no checkout desta aba (só em memória), para o aviso do link. */
  setEmail(email: string): void;
}

/** Quanto tempo o `blob:` do PDF continua válido depois do clique (o navegador já copiou). */
const OBJECT_URL_TTL_MS = 60_000;

export function initDelivery({ el, show, headers }: DeliveryOptions): Delivery {
  /** Os dois botões "Baixar PDF": o da tela "pronto" e o que aparece em "preparando". */
  const buttons = [el('download'), el('preparing-download')];
  let expiresAt: Date | null = null;
  let email: string | null = null;
  let polling = false;
  let polls = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let busy = false;
  /** Falhas seguidas do download (zera no sucesso): na terceira, a tela indica o suporte. */
  let failures = 0;

  const renderEmailNotice = () => {
    const text = emailNoticeText(email);
    setText(el('preparing-email-notice'), text);
    setText(el('ready-email-notice'), text);
  };

  const showReady = () => {
    stopPolling();
    setText(el('download-deadline'), availableUntilText(expiresAt));
    renderEmailNotice();
    setText(el('download-error'), '');
    setText(el('download-status'), '');
    show('ready');
  };

  /** Teto da espera com o pedido ainda `paid`: continua "Preparando", agora com o botão. */
  const showPreparingWithButton = () => {
    stopPolling();
    toggle(el('preparing-actions'), true);
  };

  // ---------- Espera do PDF (status `paid`) ----------

  const stopPolling = () => {
    polling = false;
    clearTimeout(pollTimer);
    pollTimer = undefined;
  };

  let watchingVisibility = false;
  const watchVisibility = () => {
    if (watchingVisibility) return;
    watchingVisibility = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        clearTimeout(pollTimer);
        pollTimer = undefined;
      } else if (polling && pollTimer === undefined) {
        void tick();
      }
    });
  };

  const schedule = () => {
    clearTimeout(pollTimer);
    pollTimer = undefined;
    if (!polling || document.hidden) return; // aba oculta: volta no visibilitychange
    if (!shouldKeepWaitingForDelivery(polls)) {
      showPreparingWithButton();
      return;
    }
    pollTimer = setTimeout(() => void tick(), DELIVERY_POLL_INTERVAL_MS);
  };

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    pollTimer = undefined;
    polls++;
    const status = await fetchStatus();
    inFlight = false;
    if (!polling) return;
    if (status === 'delivered') showReady();
    else if (status === 'gone') {
      stopPolling();
      show('not-found');
    } else schedule();
  };

  const fetchStatus = async (): Promise<'delivered' | 'gone' | 'waiting'> => {
    try {
      const response = await fetch('/api/orders/current', {
        headers: headers(),
        cache: 'no-store',
      });
      if (response.status === 404) return 'gone';
      if (!response.ok) return 'waiting';
      const summary = parseOrderSummary(await response.json().catch(() => null));
      if (!summary) return 'waiting';
      if (summary.expiresAt) expiresAt = summary.expiresAt;
      if (summary.status === 'delivered') return 'delivered';
      if (summary.status === 'expired') return 'gone';
      return 'waiting';
    } catch {
      return 'waiting';
    }
  };

  const open: Delivery['open'] = (summary) => {
    if (summary.expiresAt) expiresAt = summary.expiresAt;
    if (summary.status === 'delivered') {
      showReady();
      return;
    }
    toggle(el('preparing-actions'), false);
    setText(el('preparing-download-error'), '');
    renderEmailNotice();
    show('preparing');
    watchVisibility();
    stopPolling();
    polls = 0;
    polling = true;
    // A primeira consulta é imediata: quase sempre o PDF já ficou pronto.
    void tick();
  };

  // ---------- Download ----------

  const setBusy = (value: boolean) => {
    busy = value;
    for (const button of buttons) {
      if (button instanceof HTMLButtonElement) {
        button.disabled = value;
        button.textContent = value ? 'Baixando...' : 'Baixar PDF';
      }
    }
  };

  const downloadPdf = async (errorEl: HTMLElement | null) => {
    if (busy) return;
    setBusy(true);
    setText(errorEl, '');
    setText(el('download-status'), '');
    let response: Response | null;
    try {
      response = await fetch('/api/orders/current/download', {
        headers: headers(),
        cache: 'no-store',
      });
    } catch {
      response = null;
    }
    if (response?.ok) {
      try {
        const blob = await response.blob();
        saveFile(
          new Blob([blob], { type: 'application/pdf' }),
          filenameFromDisposition(response.headers.get('content-disposition')),
        );
        failures = 0;
        setBusy(false);
        // Baixou: o PDF existe. Vindo de "Preparando", agora a tela é a de "pronto".
        if (el('ready')?.hidden) showReady();
        setText(el('download-status'), 'Download iniciado. Confira a pasta de downloads.');
        return;
      } catch {
        response = null;
      }
    }
    setBusy(false);
    failures++;
    const body: unknown = response ? await response.json().catch(() => null) : null;
    const code = typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
    const failure = downloadFailure(response ? response.status : null, code, failures);
    if (failure.kind === 'not_found') show('not-found');
    else setText(errorEl, failure.message);
  };

  el('download')?.addEventListener('click', () => void downloadPdf(el('download-error')));
  el('preparing-download')?.addEventListener(
    'click',
    () => void downloadPdf(el('preparing-download-error')),
  );

  const setEmail: Delivery['setEmail'] = (value) => {
    email = value;
  };

  return { open, setEmail };
}

/** Link temporário com `download`: o navegador salva o arquivo em vez de navegar. */
function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_TTL_MS);
}

function toggle(node: HTMLElement | null, visible: boolean) {
  if (node) node.hidden = !visible;
}

function setText(node: HTMLElement | null, text: string) {
  if (node) node.textContent = text;
}
