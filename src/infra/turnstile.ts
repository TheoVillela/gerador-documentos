/**
 * Verificação do Turnstile (anti-bot da Cloudflare) no servidor.
 * Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */
import type { CaptchaResult, CaptchaVerifier } from '../domain/ports';
import type { AppEnvironment } from './environment';
import { errorName, log } from './log';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** O token do widget tem no máximo 2048 caracteres (limite da Cloudflare). */
const MAX_TOKEN_LENGTH = 2048;

/**
 * Chaves secretas de TESTE da Cloudflare (públicas: sempre passa, sempre falha, "token já
 * usado"). Docs: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
 */
export const TURNSTILE_TEST_SECRET_KEYS: ReadonlySet<string> = new Set([
  '1x0000000000000000000000000000000AA',
  '2x0000000000000000000000000000000AA',
  '3x0000000000000000000000000000000AA',
]);

export interface TurnstileOptions {
  secretKey: string;
  /**
   * Hostnames onde o widget pode ter sido resolvido (ex.: `["docgen.com.br"]`).
   * Lista vazia = toda verificação é `rejected` (falha fechada): sem ela, um token
   * emitido em outro site com a nossa site key passaria.
   */
  allowedHostnames: readonly string[];
  /**
   * Em `production`, chave secreta de teste conta como segredo ausente (500 + log) e resposta
   * com `metadata.result_with_testing_key` é recusada: uma chave de teste deixa qualquer robô
   * passar. Obrigatório de propósito: quem monta o verificador tem de decidir.
   */
  environment: AppEnvironment;
  timeoutMs?: number;
  /** Injetável para teste; no Worker é o `fetch` global. */
  fetch?: typeof fetch;
}

export class TurnstileVerifier implements CaptchaVerifier {
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly allowedHostnames: ReadonlySet<string>;

  constructor(private readonly options: TurnstileOptions) {
    // Embrulhado numa função: guardar o `fetch` global como método e chamá-lo com
    // `this` = esta instância lança "Illegal invocation" no workerd (no Node passa).
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.allowedHostnames = new Set(normalizeHostnames(options.allowedHostnames));
  }

  private get isProduction(): boolean {
    return this.options.environment === 'production';
  }

  async verify(
    token: string,
    remoteIp: string | null,
    expectedAction: string,
  ): Promise<CaptchaResult> {
    // Sem segredo é erro de deploy: lança (vira 500 + log) só nas rotas que usam o
    // captcha. No construtor derrubaria toda requisição, inclusive o /api/health.
    if (!this.options.secretKey) throw new Error('TURNSTILE_SECRET_KEY is not configured');
    if (this.isProduction && TURNSTILE_TEST_SECRET_KEYS.has(this.options.secretKey)) {
      // Mesmo tratamento do segredo ausente: o pedido não passa com um captcha de mentira.
      log.error({ event: 'config.test_credential', component: 'turnstile' });
      throw new Error('TURNSTILE_SECRET_KEY is a test key in production');
    }
    if (this.allowedHostnames.size === 0) {
      // Configuração faltando, não ataque: warn para aparecer no painel. Recusa sem
      // gastar a chamada à Cloudflare.
      log.warn({ event: 'captcha.misconfigured', error: 'no_allowed_hostnames' });
      return 'rejected';
    }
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
      return this.judge(result, expectedAction);
    } catch (err) {
      // Rede, timeout ou JSON inválido: não sabemos a resposta. Falha fechada.
      // Loga só o nome (TimeoutError, TypeError...): sem ele, um bug de configuração
      // viraria um 503 silencioso em todo pedido.
      log.warn({ event: 'captcha.unavailable', error: errorName(err) });
      return 'unavailable';
    }
  }

  /** `ok` só com `success === true`, a ação esperada e um hostname da lista. */
  private judge(result: unknown, expectedAction: string): CaptchaResult {
    if (!isRecord(result) || result.success !== true) return 'rejected';

    // As chaves de TESTE da Cloudflare não devolvem `action` (e o hostname é sempre
    // "example.com"). Só nesse caso a ação fica sem conferir: com a chave de teste
    // configurada, qualquer token de teste já passa, então não há o que proteger.
    const testingKey =
      isRecord(result.metadata) && result.metadata.result_with_testing_key === true;
    if (testingKey && this.isProduction) {
      // Defesa em profundidade: com a chave real isto não acontece (a Cloudflare recusa o
      // token de teste). Se acontecer, a chave configurada é de teste por algum caminho.
      log.error({ event: 'captcha.rejected', error: 'testing_key_result' });
      return 'rejected';
    }
    const actionOk =
      result.action === expectedAction || (testingKey && result.action === undefined);
    if (!actionOk) {
      log.info({ event: 'captcha.rejected', error: 'action_mismatch' });
      return 'rejected';
    }

    const hostname = typeof result.hostname === 'string' ? result.hostname.toLowerCase() : '';
    if (!this.allowedHostnames.has(hostname)) {
      // warn: quase sempre é a lista do ambiente desatualizada (domínio novo).
      log.warn({ event: 'captcha.rejected', error: 'hostname_mismatch' });
      return 'rejected';
    }
    return 'ok';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * `TURNSTILE_ALLOWED_HOSTNAMES` ("a.com, b.com") → `["a.com", "b.com"]`.
 * Espaços e itens vazios somem; tudo em minúsculas (hostname não diferencia).
 * Item com `/` ou `:` (URL, porta: "https://a.com") nunca bate com o `hostname` da
 * Cloudflare: é descartado, com warn de configuração (sem o valor).
 */
export function parseAllowedHostnames(value: string | undefined): string[] {
  const entries = normalizeHostnames((value ?? '').split(','));
  const valid = entries.filter((h) => !/[/:]/.test(h));
  if (valid.length < entries.length) {
    log.warn({ event: 'captcha.misconfigured', error: 'invalid_hostname_entry' });
  }
  return valid;
}

function normalizeHostnames(list: readonly string[]): string[] {
  return list.map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0);
}
