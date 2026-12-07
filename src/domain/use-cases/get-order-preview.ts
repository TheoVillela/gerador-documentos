/**
 * Caso de uso: gerar a prévia do documento (PDF com marca d'água e trechos bloqueados).
 *
 * A prévia é gerada sob demanda a cada pedido e nunca é guardada (nem no R2): ela é
 * barata de gerar e guardar só aumentaria o que precisa ser apagado pela LGPD.
 */
import { isAccessible } from '../orders';
import type { Clock, OrderRepository } from '../ports';
import type { TemplateCatalog } from '../templates';
import { findOrderByToken } from './get-order';

export interface GetOrderPreviewDeps {
  orders: OrderRepository;
  templates: TemplateCatalog;
  clock: Clock;
}

export type GetOrderPreviewResult =
  | { ok: true; pdf: Uint8Array; filename: string; orderId: string; templateId: string }
  | { ok: false; error: 'not_found' }
  | { ok: false; error: 'preview_failed'; orderId: string; cause: unknown };

/**
 * `not_found` para token ausente, mal formado ou inexistente, pedido expirado ou
 * dados já apagados: a rota responde o mesmo 404 em todos, sem revelar qual foi.
 *
 * `preview_failed` quando a geração falha: template da versão gravada sumiu do
 * registro, `ZodError` (dado antigo que a versão não aceita mais) ou `PdfTooLongError`.
 * São bugs nossos, não culpa de quem pediu; o `orderId` vai junto para o log achar o pedido.
 *
 * Falha do banco na busca NÃO é capturada aqui: sobe para o tratador global da API,
 * como em qualquer outra rota.
 */
export async function getOrderPreview(
  token: string,
  deps: GetOrderPreviewDeps,
): Promise<GetOrderPreviewResult> {
  const order = await findOrderByToken(token, deps.orders);
  if (!order) return { ok: false, error: 'not_found' };
  const now = deps.clock.now();
  // Venceu o prazo (48 h sem pagamento, 30 dias pago, ou já `expired`) mas o cron
  // ainda não limpou: trata como já apagado.
  if (!isAccessible(order, now)) return { ok: false, error: 'not_found' };
  const formData = order.formData;

  try {
    // A versão gravada no pedido, não a mais nova: o texto é o que a pessoa vai comprar.
    const template = deps.templates.get(order.templateId, order.templateVersion);
    if (!template) {
      throw new Error(`Template ${order.templateId} v${order.templateVersion} não registrado.`);
    }
    const pdf = await template.generate(formData, { preview: true, createdAt: now });
    // Nome fixo pelo tipo de documento: nunca o nome da pessoa (vai para o disco de quem baixa).
    return {
      ok: true,
      pdf,
      filename: `${template.meta.id}-previa.pdf`,
      orderId: order.id,
      templateId: template.meta.id,
    };
  } catch (cause) {
    return { ok: false, error: 'preview_failed', orderId: order.id, cause };
  }
}
