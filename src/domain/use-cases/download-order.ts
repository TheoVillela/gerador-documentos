/**
 * Caso de uso: baixar o PDF final do pedido pelo token do link.
 *
 * Só pedido pago (`paid`/`delivered`), dentro do prazo e com os dados guardados. Se ainda
 * estiver `paid` (a entrega do webhook falhou ou ainda não terminou), tenta entregar aqui:
 * é a "nova tentativa no próximo acesso".
 */
import { isAccessible } from '../orders';
import { deliverOrder, type DeliverOrderDeps, type DeliveryStage } from './deliver-order';
import { findOrderByToken } from './get-order';

export type DownloadOrderDeps = DeliverOrderDeps;

/** O que pode ir no nome do arquivo (o slug do documento); fora disso, nome genérico. */
const SAFE_SLUG = /^[a-z0-9-]{1,64}$/;

export type DownloadOrderResult =
  | {
      ok: true;
      pdf: Uint8Array;
      filename: string;
      orderId: string;
      templateId: string;
      templateVersion: number;
      /** `true` quando a entrega aconteceu nesta chamada (para o log). */
      deliveredNow: boolean;
      orphanCleanupFailed: boolean;
    }
  /** Token ausente, mal formado ou inexistente; vencido; apagado; ou ainda não pago. */
  | { ok: false; error: 'not_found' }
  /** Pago, mas a entrega falhou agora nesta etapa: o pedido continua `paid`. */
  | {
      ok: false;
      error: 'delivery_failed';
      orderId: string;
      stage: DeliveryStage;
      cause: unknown;
      orphanCleanupFailed: boolean;
    }
  /** O pedido mudou entre a leitura e a entrega (ex.: venceu agora): a próxima tentativa decide. */
  | { ok: false; error: 'order_changed'; orderId: string; orphanCleanupFailed: boolean }
  /** `delivered`, mas o objeto não está no storage (não deveria acontecer): erro nosso. */
  | { ok: false; error: 'file_missing'; orderId: string };

/** Nome do arquivo que vai para o disco de quem baixa: nunca dado da pessoa. */
export function downloadFilename(templateId: string): string {
  return SAFE_SLUG.test(templateId) ? `${templateId}.pdf` : 'documento.pdf';
}

export async function downloadOrder(
  token: string,
  deps: DownloadOrderDeps,
): Promise<DownloadOrderResult> {
  const found = await findOrderByToken(token, deps.orders);
  if (!found || !isAccessible(found, deps.clock.now())) return { ok: false, error: 'not_found' };
  // `draft`/`awaiting_payment` respondem igual a "não existe": não revela o status a quem
  // tem um token, e não há como baixar antes do webhook confirmar o pagamento.
  if (found.status !== 'paid' && found.status !== 'delivered') {
    return { ok: false, error: 'not_found' };
  }

  let pdfKey = found.pdfKey;
  let deliveredNow = false;
  let orphanCleanupFailed = false;
  if (found.status === 'paid') {
    const delivery = await deliverOrder(found.id, deps);
    if (!delivery.ok) {
      if (delivery.error === 'delivery_failed' || delivery.error === 'order_changed') {
        return { ...delivery, orderId: found.id };
      }
      // `not_deliverable`: mudou entre as duas leituras (venceu, foi apagado).
      return { ok: false, error: 'order_changed', orderId: found.id, orphanCleanupFailed: false };
    }
    pdfKey = delivery.order.pdfKey;
    deliveredNow = delivery.deliveredNow;
    orphanCleanupFailed = delivery.orphanCleanupFailed;
  }

  const pdf = pdfKey === null ? null : await deps.files.get(pdfKey);
  if (!pdf) return { ok: false, error: 'file_missing', orderId: found.id };
  return {
    ok: true,
    pdf,
    filename: downloadFilename(found.templateId),
    orderId: found.id,
    templateId: found.templateId,
    templateVersion: found.templateVersion,
    deliveredNow,
    orphanCleanupFailed,
  };
}
