/**
 * E-mail com o link do pedido, disparado pelo webhook confirmado, na mesma tarefa do
 * `waitUntil` e ANTES da entrega do PDF (o link abre o /pedido, que mostra "Preparando" e
 * gera o PDF no download se ainda faltar).
 *
 * Nunca rejeita e nunca muda a resposta do webhook. Log só com o id do pedido e o
 * código/nome do erro: nada de e-mail, token, link ou resposta do provedor.
 */
import { sendOrderLink } from '../domain/use-cases/send-order-link';
import type { Deps } from './deps';
import { EmailSendError } from '../infra/email/resend';
import { errorName, log } from '../infra/log';

export type OrderLinkEmailDeps = Pick<Deps, 'orders' | 'clock' | 'email'> & {
  /** Injetável para teste (ver `SendOrderLinkDeps.newToken`). */
  newToken?: () => string;
};

export async function sendOrderLinkAndLog(
  orderId: string,
  deps: OrderLinkEmailDeps,
): Promise<void> {
  const { email } = deps;
  if (!email.enabled) {
    // Sem chave é o esperado no dev (warn); o resto é erro de configuração do deploy.
    const fields = { event: 'email.skipped', order_id: orderId, error: email.reason };
    if (email.reason === 'api_key_missing') log.warn(fields);
    else log.error(fields);
    return;
  }
  // Antes de qualquer coisa: se a invocação morrer entre gravar o hash e o Resend aceitar,
  // sobra um `email.started` sem `email.sent`/`email.failed`/`email.skipped`.
  log.info({ event: 'email.started', order_id: orderId });
  try {
    const result = await sendOrderLink(orderId, {
      orders: deps.orders,
      mailer: email.mailer,
      clock: deps.clock,
      siteUrl: email.siteUrl,
      newToken: deps.newToken,
    });
    switch (result.outcome) {
      case 'sent':
        log.info({ event: 'email.sent', order_id: orderId });
        return;
      case 'already_sent':
        log.info({ event: 'email.skipped', order_id: orderId, error: 'already_sent' });
        return;
      case 'not_eligible':
        // Acabou de ser confirmado e não dá para mandar (sem e-mail, dados apagados): investigar.
        log.warn({ event: 'email.skipped', order_id: orderId, error: 'not_eligible' });
        return;
      case 'failed':
        logFailure(orderId, result.cause);
        return;
    }
  } catch (cause) {
    // Banco fora na leitura ou na gravação do hash.
    logFailure(orderId, cause);
  }
}

function logFailure(orderId: string, cause: unknown): void {
  if (cause instanceof EmailSendError) {
    log.error({
      event: 'email.failed',
      order_id: orderId,
      error: cause.code,
      status: cause.httpStatus === null ? undefined : String(cause.httpStatus),
    });
    return;
  }
  log.error({ event: 'email.failed', order_id: orderId, error: errorName(cause) });
}
