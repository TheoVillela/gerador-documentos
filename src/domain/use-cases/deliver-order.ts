/**
 * Caso de uso: entregar o pedido pago (gerar o PDF final, guardar no storage e marcar
 * `delivered`).
 *
 * Dois gatilhos chamam este caso de uso: o webhook (depois de responder ao gateway, em
 * segundo plano) e o download (quando o pedido ainda está `paid`, ou seja, a entrega do
 * webhook falhou ou ainda não terminou). Os dois podem rodar ao mesmo tempo para o mesmo
 * pedido: quem decide é o compare-and-set `paid → delivered` do banco (`markDelivered`).
 * Quem perde apaga o PDF que acabou de gravar, e no fim o pedido tem um PDF só e o storage
 * não guarda nenhum PDF sem referência (o cron LGPD só apaga o que está em `pdf_key`).
 *
 * Falha (geração, storage ou banco): o pedido continua `paid` e o resultado diz a etapa.
 * Nada é cobrado de novo; o próximo download tenta outra vez.
 */
import { isAccessible, type Order } from '../orders';
import type { Clock, FileStorage, OrderRepository } from '../ports';
import type { TemplateCatalog } from '../templates';

export interface DeliverOrderDeps {
  orders: OrderRepository;
  templates: TemplateCatalog;
  files: FileStorage;
  clock: Clock;
  /** Parte aleatória da chave do PDF. Padrão: `crypto.randomUUID()` (os testes fixam). */
  newObjectId?: () => string;
}

/** Prefixo das chaves dos PDFs finais no storage. */
export const PDF_KEY_PREFIX = 'pdf/';

export type DeliveryStage = 'generate' | 'storage' | 'database';

export type DeliverOrderResult =
  /**
   * O pedido está `delivered` com `pdfKey` (entregue agora, por outra chamada concorrente,
   * ou antes). `orphanCleanupFailed`: perdemos a corrida e o PDF que gravamos não pôde ser
   * apagado; quem chama loga `error` (a regra de ciclo de vida do bucket é a rede de segurança).
   */
  | {
      ok: true;
      order: Order & { pdfKey: string };
      /** `true` só para quem gerou e marcou o PDF nesta chamada (para o log `order.delivered`). */
      deliveredNow: boolean;
      orphanCleanupFailed: boolean;
    }
  /** Pedido inexistente, vencido, sem dados ou que não está pago: nada a entregar. */
  | { ok: false; error: 'not_deliverable' }
  /**
   * Gravamos o PDF, mas o pedido mudou antes de marcarmos (ex.: a limpeza LGPD apagou os dados
   * no meio): o nosso PDF não é de ninguém e foi apagado. `orphanCleanupFailed`: não deu para
   * apagar; quem chama loga `delivery.orphan_pdf`.
   */
  | { ok: false; error: 'order_changed'; orderId: string; orphanCleanupFailed: boolean }
  /**
   * A entrega falhou nesta etapa; o pedido continua `paid`. `generate` é permanente (o mesmo
   * dado com o mesmo template falha de novo); `storage`/`database` podem passar na próxima.
   * `orphanCleanupFailed`: o PDF já estava gravado e não deu para apagá-lo.
   */
  | {
      ok: false;
      error: 'delivery_failed';
      stage: DeliveryStage;
      orderId: string;
      cause: unknown;
      orphanCleanupFailed: boolean;
    };

/** Entregue e com chave: o único estado em que existe PDF final para servir. */
function deliveredWithKey(order: Order): order is Order & { pdfKey: string } {
  return order.status === 'delivered' && order.pdfKey !== null;
}

/**
 * `orderId` é sempre um id interno (do pagamento confirmado, ou do pedido achado pelo
 * token): nunca vem do usuário.
 */
export async function deliverOrder(
  orderId: string,
  deps: DeliverOrderDeps,
): Promise<DeliverOrderResult> {
  const order = await deps.orders.findById(orderId);
  if (!order) return { ok: false, error: 'not_deliverable' };
  const now = deps.clock.now();
  if (!isAccessible(order, now)) return { ok: false, error: 'not_deliverable' };
  // Idempotente: já entregue (webhook repetido, ou o download chegou depois do webhook).
  if (deliveredWithKey(order)) {
    return { ok: true, order, deliveredNow: false, orphanCleanupFailed: false };
  }
  if (order.status !== 'paid') return { ok: false, error: 'not_deliverable' };

  const fail = (
    stage: DeliveryStage,
    cause: unknown,
    orphanCleanupFailed = false,
  ): DeliverOrderResult => ({
    ok: false,
    error: 'delivery_failed',
    stage,
    orderId: order.id,
    cause,
    orphanCleanupFailed,
  });

  let pdf: Uint8Array;
  try {
    // A versão gravada no pedido, não a mais nova: é o texto que a pessoa viu e comprou.
    const template = deps.templates.get(order.templateId, order.templateVersion);
    if (!template) {
      throw new Error(`Template ${order.templateId} v${order.templateVersion} não registrado.`);
    }
    pdf = await template.generate(order.formData, { preview: false, createdAt: now });
  } catch (cause) {
    return fail('generate', cause);
  }

  // Chave aleatória, nunca o id do pedido: quem souber um id (logs, painel) não deduz a chave.
  const key = `${PDF_KEY_PREFIX}${(deps.newObjectId ?? (() => crypto.randomUUID()))()}`;
  try {
    await deps.files.put(key, pdf, 'application/pdf');
  } catch (cause) {
    return fail('storage', cause);
  }

  let marked: boolean;
  try {
    marked = await deps.orders.markDelivered(order.id, key);
  } catch (cause) {
    // Sem referência no banco, o objeto ficaria órfão: apaga (melhor esforço).
    const cleaned = await deleteQuietly(deps.files, key);
    return fail('database', cause, !cleaned);
  }
  if (marked) {
    return {
      ok: true,
      order: { ...order, status: 'delivered', pdfKey: key },
      deliveredNow: true,
      orphanCleanupFailed: false,
    };
  }

  // Perdemos a corrida (outra entrega marcou antes) ou o pedido mudou (ex.: limpeza LGPD).
  // O nosso PDF não é referenciado por ninguém: apaga, e devolve o estado real do pedido.
  const cleaned = await deleteQuietly(deps.files, key);
  const current = await deps.orders.findById(order.id);
  if (current && deliveredWithKey(current)) {
    return { ok: true, order: current, deliveredNow: false, orphanCleanupFailed: !cleaned };
  }
  return { ok: false, error: 'order_changed', orderId: order.id, orphanCleanupFailed: !cleaned };
}

/** `true` se apagou. O erro não sobe: quem chama já está tratando outra situação. */
async function deleteQuietly(files: FileStorage, key: string): Promise<boolean> {
  try {
    await files.delete(key);
    return true;
  } catch {
    return false;
  }
}
