/**
 * Etapas de pagamento da página /pedido: e-mail + Turnstile → Pix (QR e copia e cola)
 * → espera da confirmação, consultando `GET /api/orders/current`.
 *
 * A tela nunca decide que o pedido está pago: ela só mostra o status que a API devolve
 * (e a API só muda para `paid` pelo webhook do gateway).
 */
import { CAPTCHA_ACTIONS } from '../../domain/captcha-actions';
import { loadTurnstile, type TurnstileApi } from '../form/turnstile';
import {
  checkoutFailure,
  deadlineText,
  isPaidStatus,
  parseCheckoutResponse,
  pixEmailText,
  POLL_INTERVAL_MS,
  shouldKeepPolling,
  type PixView,
} from './checkout';
import { parseOrderSummary } from './fragment';
import type { View } from './order-page';

export interface PaymentOptions {
  el: (id: string) => HTMLElement | null;
  show: (view: View, focus?: boolean) => void;
  /** Cabeçalho com o token do pedido (montado na hora: o token nunca fica guardado aqui). */
  headers: () => Record<string, string>;
  siteKey: string;
  /** Pedido pago (confirmado pelo webhook, ou já estava pago): segue para a entrega. */
  onPaid: () => void;
  /** E-mail aceito no checkout (Pix gerado): a entrega o cita no aviso do link. */
  onEmail: (email: string) => void;
}

export function initPayment({ el, show, headers, siteKey, onPaid, onEmail }: PaymentOptions): void {
  const form = el('checkout-form');
  const emailInput = el('email');
  const submit = el('checkout-submit');
  const codeInput = el('pix-code');

  let widget: { api: TurnstileApi; id: string } | null = null;
  let captchaToken = '';
  let pix: PixView | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let polls = 0;
  let polling = false;
  /** Uma consulta por vez (o timer e a volta para a aba podem coincidir). */
  let inFlight = false;

  // ---------- Turnstile (carregado só agora, depois do replaceState) ----------

  const prepareCaptcha = async () => {
    setText(el('captcha-error'), '');
    captchaToken = '';
    if (widget) {
      widget.api.reset(widget.id);
      return;
    }
    const container = el('captcha');
    if (!container) return;
    try {
      const api = await loadTurnstile();
      if (widget) return; // outra chamada já renderizou enquanto o script carregava
      const id = api.render(container, {
        sitekey: siteKey,
        action: CAPTCHA_ACTIONS.checkout,
        language: 'pt-br',
        size: 'flexible',
        theme: 'light',
        callback: (t) => {
          captchaToken = t;
          setText(el('captcha-error'), '');
        },
        'expired-callback': () => (captchaToken = ''),
        'error-callback': () => (captchaToken = ''),
      });
      if (id) widget = { api, id };
    } catch {
      setText(
        el('captcha-error'),
        'Não foi possível carregar a verificação anti-robô. Confira sua conexão e tente de novo.',
      );
    }
  };

  // ---------- Etapa do e-mail ----------

  const openCheckout = () => {
    stopPolling();
    setText(el('checkout-error'), '');
    show('checkout');
    void prepareCaptcha();
  };

  el('pay')?.addEventListener('click', openCheckout);
  el('pix-new')?.addEventListener('click', openCheckout);
  el('checkout-back')?.addEventListener('click', () => show('content'));

  const setEmailError = (message: string) => {
    setText(el('email-error'), message);
    if (emailInput instanceof HTMLInputElement) {
      emailInput.setAttribute('aria-invalid', message ? 'true' : 'false');
      if (message) emailInput.focus();
    }
  };

  const setBusy = (busy: boolean) => {
    if (submit instanceof HTMLButtonElement) {
      submit.disabled = busy;
      submit.textContent = busy ? 'Gerando o Pix...' : 'Gerar Pix';
    }
  };

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    void sendCheckout();
  });

  const sendCheckout = async () => {
    if (!(emailInput instanceof HTMLInputElement)) return;
    setText(el('checkout-error'), '');
    setEmailError('');
    emailInput.value = emailInput.value.trim();
    if (!emailInput.value || !emailInput.checkValidity()) {
      setEmailError('Informe um e-mail válido, como voce@email.com.');
      return;
    }
    if (!captchaToken) {
      setText(el('captcha-error'), 'Conclua a verificação anti-robô acima do botão.');
      if (!widget) void prepareCaptcha();
      return;
    }

    // Token do Turnstile é de uso único: depois deste envio, sempre um novo desafio.
    const usedToken = captchaToken;
    captchaToken = '';
    setBusy(true);
    let response: Response | null;
    try {
      response = await fetch('/api/orders/current/checkout', {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        body: JSON.stringify({ email: emailInput.value, captchaToken: usedToken }),
        cache: 'no-store',
      });
    } catch {
      response = null;
    }
    setBusy(false);
    if (widget) widget.api.reset(widget.id);

    if (response?.ok) {
      const view = parseCheckoutResponse(await response.json().catch(() => null));
      if (view) {
        // O e-mail que o servidor aceitou (o do campo, já sem espaços): só em memória.
        const email = emailInput.value;
        setText(el('pix-email'), pixEmailText(email));
        onEmail(email);
        showPix(view);
        return;
      }
    }
    if (!response || response.ok) {
      setText(el('checkout-error'), 'Algo deu errado. Confira sua conexão e tente de novo.');
      return;
    }
    const body: unknown = await response.json().catch(() => null);
    const code = typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
    const failure = checkoutFailure(response.status, code);
    if (failure.kind === 'email') setEmailError(failure.message);
    else if (failure.kind === 'not_found') show('not-found');
    else if (failure.kind === 'already_paid') onPaid();
    else setText(el('checkout-error'), failure.message);
  };

  // ---------- Etapa do Pix ----------

  const showPix = (view: PixView) => {
    pix = view;
    const qr = el('pix-qr');
    if (qr instanceof HTMLImageElement) {
      if (view.qrPngBase64) {
        qr.src = `data:image/png;base64,${view.qrPngBase64}`;
        qr.hidden = false;
      } else {
        qr.removeAttribute('src');
        qr.hidden = true;
      }
    }
    if (codeInput instanceof HTMLInputElement) codeInput.value = view.copyPaste;
    setText(el('pix-copy-status'), '');
    setWaiting();
    show('pix');
    startPolling();
  };

  /** Texto do quadro de status. Só muda quando o estado muda (o leitor de tela anuncia). */
  const setStatus = (title: string, text: string) => {
    setText(el('pix-status-title'), title);
    setText(el('pix-status-text'), text);
  };

  const setWaiting = () => {
    if (!pix) return;
    setStatus(
      'Aguardando o pagamento',
      `${deadlineText(pix.expiresAt)} Esta tela atualiza sozinha.`,
    );
    toggle(el('pix-code-block'), true);
    toggle(el('pix-new'), false);
    toggle(el('pix-check'), false);
  };

  const setExpired = () => {
    const codeBlock = el('pix-code-block');
    const wasShowingCode = codeBlock !== null && !codeBlock.hidden;
    setStatus(
      'Este Pix venceu',
      'Se você já pagou, a confirmação aparece aqui em instantes. Se não pagou, gere um novo Pix.',
    );
    // Sem QR nem código vencido na tela: ninguém tenta pagar um Pix que o banco recusa.
    toggle(codeBlock, false);
    toggle(el('pix-new'), true);
    toggle(el('pix-check'), true);
    // O bloco do código (onde o foco podia estar, ex.: no "Copiar") sumiu: o foco vai para a
    // próxima ação. Só na transição, não a cada consulta da folga depois do vencimento.
    if (wasShowingCode) el('pix-new')?.focus();
  };

  const setStopped = () => {
    setStatus(
      'Paramos de atualizar sozinho',
      'Já pagou? Toque em "Verificar pagamento" para conferir.',
    );
    toggle(el('pix-check'), true);
  };

  const isExpiredNow = () => pix !== null && Date.now() >= pix.expiresAt.getTime();

  // ---------- Consulta do status ----------

  const stopPolling = () => {
    polling = false;
    clearTimeout(pollTimer);
    pollTimer = undefined;
  };

  let watchingVisibility = false;
  /** Registrado na primeira espera (não antes: quem só vê a prévia não precisa dele). */
  const watchVisibility = () => {
    if (watchingVisibility) return;
    watchingVisibility = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        clearTimeout(pollTimer);
        pollTimer = undefined;
      } else if (polling && pollTimer === undefined) {
        // Voltou para a aba: confere na hora (o pagamento pode ter caído enquanto estava fora).
        void tick();
      }
    });
  };

  const startPolling = () => {
    watchVisibility();
    stopPolling();
    polls = 0;
    polling = true;
    schedule();
  };

  const schedule = () => {
    clearTimeout(pollTimer);
    pollTimer = undefined;
    if (!polling || !pix || document.hidden) return; // aba oculta: volta no visibilitychange
    if (!shouldKeepPolling(pix.expiresAt, new Date(), polls)) {
      polling = false;
      if (isExpiredNow()) setExpired();
      else setStopped();
      return;
    }
    pollTimer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
  };

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    pollTimer = undefined;
    polls++;
    const status = await fetchStatus();
    inFlight = false;
    if (!polling) return; // a pessoa saiu da etapa enquanto a consulta voltava
    if (status === 'paid') {
      stopPolling();
      onPaid();
      return;
    }
    if (status === 'gone') {
      stopPolling();
      show('not-found');
      return;
    }
    if (isExpiredNow()) setExpired();
    schedule();
  };

  /** `paid`, `gone` (404 ou expirado) ou `waiting` (inclusive erro de rede: tenta de novo). */
  const fetchStatus = async (): Promise<'paid' | 'gone' | 'waiting'> => {
    try {
      const response = await fetch('/api/orders/current', {
        headers: headers(),
        cache: 'no-store',
      });
      if (response.status === 404) return 'gone';
      if (!response.ok) return 'waiting';
      const summary = parseOrderSummary(await response.json().catch(() => null));
      if (!summary) return 'waiting';
      if (isPaidStatus(summary.status)) return 'paid';
      if (summary.status === 'expired') return 'gone';
      return 'waiting';
    } catch {
      return 'waiting';
    }
  };

  el('pix-check')?.addEventListener('click', () => {
    polls = 0;
    polling = true;
    if (!isExpiredNow()) setWaiting();
    void tick();
  });

  // ---------- Copiar ----------

  el('pix-copy')?.addEventListener('click', async () => {
    if (!(codeInput instanceof HTMLInputElement)) return;
    try {
      await navigator.clipboard.writeText(codeInput.value);
      setText(el('pix-copy-status'), 'Código copiado. Cole no app do seu banco, na opção Pix.');
    } catch {
      // Sem Clipboard API (navegador antigo, contexto sem permissão): seleciona o texto.
      codeInput.focus();
      codeInput.select();
      setText(
        el('pix-copy-status'),
        'Código selecionado. Use o comando de copiar do seu aparelho.',
      );
    }
  });
}

function toggle(node: HTMLElement | null, visible: boolean) {
  if (node) node.hidden = !visible;
}

function setText(node: HTMLElement | null, text: string) {
  if (node) node.textContent = text;
}
