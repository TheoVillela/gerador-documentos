/**
 * Log estruturado (uma linha JSON por evento, lida pelo Workers Logs).
 *
 * Os campos aceitos são uma lista fechada e tipada: `formData`, `email`, CPF ou
 * qualquer dado do formulário nem compilam como campo de log (o TypeScript recusa
 * propriedade a mais num objeto literal). Para logar algo novo, acrescente o campo
 * aqui e pense duas vezes se ele pode carregar dado pessoal.
 */
export interface LogFields {
  /** Nome do evento, em `area.acao` (ex.: `order.created`). */
  event: string;
  order_id?: string;
  payment_id?: string;
  /**
   * Id da cobrança no gateway (ex.: order do Mercado Pago). Não é dado pessoal nem segredo:
   * serve para achar a cobrança no painel do gateway (estorno manual).
   */
  provider_ref?: string;
  /** Tópico de webhook ignorado: só nomes no formato `[a-z_.]`, senão `invalid`. */
  topic?: string;
  template_id?: string;
  template_version?: number;
  status?: string;
  /**
   * Código de erro nosso (`captcha_failed`) ou `err.name`. NUNCA `err.message`.
   * No e-mail do link (`email.sent`/`email.failed`/`email.skipped`): o código do
   * `EmailSendError` (`timeout`, `http_error`...) ou o motivo do pulo (`api_key_missing`,
   * `already_sent`...). O destinatário, o token e o link nunca entram no log.
   */
  error?: string;
  component?: string;
  duration_ms?: number;
  /**
   * Etapa que falhou: na limpeza (`cron.purge_failed`), `storage` ou `database`; na
   * entrega do PDF (`delivery.failed`), também `generate`.
   */
  stage?: 'generate' | 'storage' | 'database';
  /** Contagens da limpeza (`cron.purge_done`, `cron.purge_capped`). */
  erased?: number;
  skipped?: number;
  failed?: number;
  batches?: number;
  /** Minutos que um pedido pago está sem entrega (`delivery.stuck`). */
  stuck_minutes?: number;
  /** Contagem genérica de um evento (ex.: pedidos parados listados). */
  count?: number;
}

type Level = 'info' | 'warn' | 'error';

function write(level: Level, fields: LogFields) {
  const line = JSON.stringify({ level, ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const log = {
  info: (fields: LogFields) => write('info', fields),
  warn: (fields: LogFields) => write('warn', fields),
  error: (fields: LogFields) => write('error', fields),
};

/** Nome do erro para o log: a mensagem pode carregar query, parâmetros ou texto digitado. */
export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown';
}
