/**
 * E-mail: Resend, com `fetch` puro (sem SDK, sem dependência nova).
 * Docs (lidas em 04/12/2026):
 * - envio: https://resend.com/docs/api-reference/emails/send-email
 * - idempotência: https://resend.com/docs/dashboard/emails/idempotency-keys
 *   (cabeçalho `Idempotency-Key`, até 256 caracteres, guardado por 24 h)
 *
 * O que nunca sai daqui: a chave da API, o destinatário, o corpo da mensagem e o corpo da
 * resposta do Resend (que pode repetir o destinatário). Erro vira `EmailSendError` com código
 * e status HTTP, e só isso vai para o log.
 */
import type { EmailMessage, Mailer } from '../../domain/ports';

const API_URL = 'https://api.resend.com/emails';
const MAX_IDEMPOTENCY_KEY_LENGTH = 256;

export type EmailSendErrorCode = 'config' | 'timeout' | 'network' | 'http_error';

export class EmailSendError extends Error {
  override name = 'EmailSendError';
  constructor(
    readonly code: EmailSendErrorCode,
    /** Status HTTP da resposta do Resend, quando houve resposta. */
    readonly httpStatus: number | null = null,
  ) {
    super(`email send error: ${code}${httpStatus === null ? '' : ` (${httpStatus})`}`);
  }
}

export interface ResendOptions {
  /** `RESEND_API_KEY`. */
  apiKey: string;
  /** `EMAIL_FROM`, ex.: `DocGen <onboarding@resend.dev>`. */
  from: string;
  timeoutMs?: number;
  /** Injetável para teste; no Worker é o `fetch` global. */
  fetch?: typeof fetch;
}

export class ResendMailer implements Mailer {
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: ResendOptions) {
    // Embrulhado numa função: o `fetch` global chamado como método desta instância lança
    // "Illegal invocation" no workerd (mesmo cuidado do TurnstileVerifier).
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    // Curto: o envio roda no `waitUntil` do webhook, depois da geração do PDF.
    this.timeoutMs = options.timeoutMs ?? 8_000;
  }

  async send(message: EmailMessage): Promise<void> {
    if (!this.options.apiKey || !this.options.from) throw new EmailSendError('config');
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (message.idempotencyKey !== undefined) {
      if (message.idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
        throw new EmailSendError('config');
      }
      headers['idempotency-key'] = message.idempotencyKey;
    }

    let response: Response;
    try {
      response = await this.fetch(API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          from: this.options.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      throw new EmailSendError(
        name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
      );
    }
    // O id da mensagem não é usado; o corpo (de sucesso ou de erro) não é lido nem logado.
    await response.body?.cancel();
    if (!response.ok) throw new EmailSendError('http_error', response.status);
  }
}
