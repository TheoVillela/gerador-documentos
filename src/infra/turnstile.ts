/**
 * Verificação do Turnstile (anti-bot da Cloudflare) no servidor.
 * Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */
import type { CaptchaResult, CaptchaVerifier } from '../domain/ports';
import { errorName, log } from './log';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** O token do widget tem no máximo 2048 caracteres (limite da Cloudflare). */
const MAX_TOKEN_LENGTH = 2048;

export interface TurnstileOptions {
  secretKey: string;
  timeoutMs?: number;
  /** Injetável para teste; no Worker é o `fetch` global. */
  fetch?: typeof fetch;
}

export class TurnstileVerifier implements CaptchaVerifier {
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: TurnstileOptions) {
    // Embrulhado numa função: guardar o `fetch` global como método e chamá-lo com
    // `this` = esta instância lança "Illegal invocation" no workerd (no Node passa).
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  async verify(token: string, remoteIp: string | null): Promise<CaptchaResult> {
    // Sem segredo é erro de deploy: lança (vira 500 + log) só nas rotas que usam o
    // captcha. No construtor derrubaria toda requisição, inclusive o /api/health.
    if (!this.options.secretKey) throw new Error('TURNSTILE_SECRET_KEY is not configured');
    // Token vazio ou gigante nem vai para a Cloudflare.
    if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return 'rejected';

    const body = new FormData();
    body.append('secret', this.options.secretKey);
    body.append('response', token);
    if (remoteIp) body.append('remoteip', remoteIp);

    try {
      const response = await this.fetch(SITEVERIFY_URL, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        log.warn({ event: 'captcha.unavailable', status: String(response.status) });
        return 'unavailable';
      }
      const result: unknown = await response.json();
      return isSuccess(result) ? 'ok' : 'rejected';
    } catch (err) {
      // Rede, timeout ou JSON inválido: não sabemos a resposta. Falha fechada.
      // Loga só o nome (TimeoutError, TypeError...): sem ele, um bug de configuração
      // viraria um 503 silencioso em todo pedido.
      log.warn({ event: 'captcha.unavailable', error: errorName(err) });
      return 'unavailable';
    }
  }
}

function isSuccess(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'success' in result
    ? result.success === true
    : false;
}
