/**
 * Entrega do PDF disparada pelo webhook, depois da resposta ao gateway.
 *
 * O webhook só confirma o pagamento; gerar o PDF fica para depois da resposta
 * (`executionCtx.waitUntil`): o gateway recebe o 200 na hora e uma falha do PDF nunca
 * vira 5xx (o pagamento já está `paid`; um 5xx faria o gateway reenviar sem fim).
 * Falha = log `error` e nova tentativa no download.
 */
import type { Context } from 'hono';
import {
  deliverOrder,
  type DeliverOrderDeps,
  type DeliveryStage,
} from '../domain/use-cases/deliver-order';
import type { AppEnv } from './app-env';
import { errorName, log } from '../infra/log';

/**
 * Entrega e registra o resultado. Nunca rejeita: qualquer erro (inclusive do banco na
 * leitura) vira log. Só ids e nomes de erro: nada do formulário nem da pessoa.
 */
export async function deliverAndLog(orderId: string, deps: DeliverOrderDeps): Promise<void> {
  // Antes de gerar: se o Worker morrer no meio (ex.: "Exceeded CPU" no waitUntil), sobra um
  // `delivery.started` sem `order.delivered`/`delivery.failed` correspondente.
  log.info({ event: 'delivery.started', order_id: orderId });
  try {
    const result = await deliverOrder(orderId, deps);
    if (result.ok) {
      if (result.deliveredNow) logDelivered(result.order);
      if (result.orphanCleanupFailed) logOrphan(orderId);
      return;
    }
    if (result.error === 'delivery_failed') {
      logDeliveryFailure(result);
      return;
    }
    if (result.error === 'order_changed') {
      log.warn({ event: 'delivery.skipped', order_id: orderId, error: result.error });
      if (result.orphanCleanupFailed) logOrphan(orderId);
      return;
    }
    // Acabou de ser confirmado e já não dá para entregar (ex.: dados apagados): investigar.
    log.warn({ event: 'delivery.skipped', order_id: orderId, error: result.error });
  } catch (cause) {
    log.error({ event: 'delivery.failed', order_id: orderId, error: errorName(cause) });
  }
}

/**
 * Falha de entrega (webhook e download): `delivery.failed` com etapa e só o NOME do erro
 * (a mensagem do Zod ou do pdf-lib pode citar o texto digitado), e o órfão, se sobrou.
 */
export function logDeliveryFailure(failure: {
  orderId: string;
  stage: DeliveryStage;
  cause: unknown;
  orphanCleanupFailed: boolean;
}): void {
  log.error({
    event: 'delivery.failed',
    order_id: failure.orderId,
    stage: failure.stage,
    error: errorName(failure.cause),
  });
  if (failure.orphanCleanupFailed) logOrphan(failure.orderId);
}

export function logDelivered(order: {
  id: string;
  templateId: string;
  templateVersion: number;
}): void {
  log.info({
    event: 'order.delivered',
    order_id: order.id,
    template_id: order.templateId,
    template_version: order.templateVersion,
  });
}

/**
 * Gravamos um PDF que ninguém referencia e não deu para apagá-lo: o ciclo de vida do bucket
 * (31 dias) limpa. Só o id do pedido: a chave do PDF não vai para log.
 */
export function logOrphan(orderId: string): void {
  log.error({ event: 'delivery.orphan_pdf', order_id: orderId });
}

/**
 * Roda `task` depois da resposta, com `waitUntil` (o Worker continua vivo até a tarefa
 * terminar). Sem `ExecutionContext` (ex.: `api.request` nos testes), espera a tarefa
 * antes de responder: mais lento, mas nada se perde e o teste fica determinístico.
 * `task` não pode rejeitar (use `deliverAndLog`).
 */
export async function runAfterResponse(c: Context<AppEnv>, task: Promise<void>): Promise<void> {
  let ctx: Pick<Context<AppEnv>['executionCtx'], 'waitUntil'> | null;
  try {
    // O getter do Hono lança quando a requisição não trouxe ExecutionContext.
    ctx = c.executionCtx;
  } catch {
    ctx = null;
  }
  if (ctx) ctx.waitUntil(task);
  else await task;
}
