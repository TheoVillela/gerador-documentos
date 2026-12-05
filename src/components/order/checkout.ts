/**
 * Partes puras do pagamento na página /pedido (testáveis sem DOM): leitura da resposta
 * do checkout, mensagens de erro, prazo do Pix e regra de quando consultar o status.
 */

export interface PixView {
  copyPaste: string;
  /** PNG em base64 (vai num `data:image/png;base64,...`); `null` = só o copia e cola. */
  qrPngBase64: string | null;
  expiresAt: Date;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

/** Corpo do `POST /api/orders/current/checkout` → o Pix; `null` se vier fora do formato. */
export function parseCheckoutResponse(body: unknown): PixView | null {
  if (!isRecord(body) || !isRecord(body.pix)) return null;
  const { copyPaste, qrPngBase64, expiresAt } = body.pix;
  if (typeof copyPaste !== 'string' || !PRINTABLE_ASCII.test(copyPaste)) return null;
  if (typeof expiresAt !== 'string') return null;
  const expires = new Date(expiresAt);
  if (Number.isNaN(expires.getTime())) return null;
  // Defesa no navegador também: só base64 limpo entra no `src` da imagem.
  const qr = typeof qrPngBase64 === 'string' && BASE64.test(qrPngBase64) ? qrPngBase64 : null;
  return { copyPaste, qrPngBase64: qr, expiresAt: expires };
}

/** O que a tela faz com uma resposta de erro do checkout. */
export type CheckoutFailure =
  | { kind: 'email'; message: string }
  | { kind: 'not_found' }
  | { kind: 'already_paid' }
  | { kind: 'retry'; message: string };

export function checkoutFailure(status: number, code: unknown): CheckoutFailure {
  if (status === 404) return { kind: 'not_found' };
  if (status === 409 || code === 'already_paid') return { kind: 'already_paid' };
  if (status === 422 || code === 'invalid_email') {
    return { kind: 'email', message: 'Confira o e-mail: ele parece incompleto ou inválido.' };
  }
  if (code === 'captcha_failed') {
    return {
      kind: 'retry',
      message: 'Não conseguimos confirmar que você não é um robô. Faça a verificação de novo.',
    };
  }
  if (code === 'captcha_unavailable') {
    return {
      kind: 'retry',
      message: 'A verificação anti-robô está indisponível agora. Tente de novo em instantes.',
    };
  }
  if (code === 'payment_provider_unavailable') {
    return {
      kind: 'retry',
      message: 'Não conseguimos gerar o Pix agora. Tente de novo em instantes.',
    };
  }
  return { kind: 'retry', message: 'Algo deu errado. Tente de novo em instantes.' };
}

/** "15:30" no fuso do aparelho. */
export function formatClock(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(date);
}

/**
 * Texto do prazo em hora absoluta ("O código vale até 15:30."). Não há contagem regressiva:
 * o texto fica certo sem ser atualizado, e o quadro `role="status"` não é reanunciado pelo
 * leitor de tela a cada consulta.
 */
export function deadlineText(expiresAt: Date): string {
  return `O código vale até ${formatClock(expiresAt)}.`;
}

/**
 * Mostrado na tela do Pix, antes de pagar: quem digitou o e-mail errado percebe aqui, e não
 * depois, quando o link não chega.
 */
export function pixEmailText(email: string): string {
  return `O link do documento vai para ${email}.`;
}

/** De quanto em quanto tempo a tela pergunta se o pagamento caiu. */
export const POLL_INTERVAL_MS = 5_000;
/**
 * Depois do vencimento, a tela ainda consulta por este tempo: quem pagou no último
 * minuto não pode ver "Pix vencido" e gerar outro enquanto o webhook ainda chega.
 */
export const POLL_GRACE_AFTER_EXPIRY_MS = 2 * 60_000;
/** Teto de consultas por Pix (30 min de Pix + folga, a cada 5 s ≈ 400). */
export const MAX_POLLS = 400;

/** Continua consultando? Para depois do vencimento + folga, ou no teto de consultas. */
export function shouldKeepPolling(expiresAt: Date, now: Date, polls: number): boolean {
  if (polls >= MAX_POLLS) return false;
  return now.getTime() < expiresAt.getTime() + POLL_GRACE_AFTER_EXPIRY_MS;
}

/** Status do pedido que encerram a espera do Pix (segue para a entrega do PDF). */
export function isPaidStatus(status: string): boolean {
  return status === 'paid' || status === 'delivered';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
