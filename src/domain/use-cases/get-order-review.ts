/**
 * Caso de uso: "Confira seus dados". Devolve os dados do pedido para LEITURA na tela
 * da prévia (rótulo + valor formatado, agrupados pelas seções do formulário) e os
 * valores como foram gravados (para o "Corrigir dados" preencher o formulário de novo).
 *
 * Exposição: a rota entrega ao dono do token TUDO o que ele digitou, inclusive o que a
 * prévia em PDF bloqueia. É seguro porque, antes do pagamento, o token só existe na aba
 * de quem criou o pedido (o link por e-mail só nasce no webhook de pagamento). Se um dia
 * houver link do pedido antes do pagamento, esta rota precisa ser revista.
 * Só antes do pagamento (`draft`/`awaiting_payment`): depois, a tela é a do download.
 * `values` só em `draft`: em `awaiting_payment` o "Corrigir dados" não existe (mínimo necessário).
 */
import { formatFieldValue } from '../format/field-value';
import { isAccessible, type OrderStatus } from '../orders';
import type { Clock, OrderRepository } from '../ports';
import type { TemplateCatalog } from '../templates';
import type { FieldMeta } from '../validation/fields';
import { findOrderByToken } from './get-order';

export interface GetOrderReviewDeps {
  orders: OrderRepository;
  templates: TemplateCatalog;
  clock: Clock;
}

export interface ReviewItem {
  label: string;
  value: string;
}

export interface ReviewSection {
  /** Nome da seção do formulário ("Quem pagou"); `null` para campos sem grupo. */
  label: string | null;
  items: ReviewItem[];
}

export type GetOrderReviewResult =
  | {
      ok: true;
      templateId: string;
      sections: ReviewSection[];
      /**
       * Dados validados e normalizados (CPF só com dígitos, dinheiro em centavos...),
       * só em `draft`; ausente em `awaiting_payment`.
       */
      values?: Record<string, unknown>;
    }
  | { ok: false; error: 'not_found' }
  | { ok: false; error: 'review_failed'; orderId: string; cause: unknown };

/** Antes do pagamento. Pago ou entregue responde o mesmo 404 (a tela já é a do download). */
const REVIEWABLE_STATUSES: readonly OrderStatus[] = ['draft', 'awaiting_payment'];

/**
 * `not_found` para token ausente, mal formado ou inexistente, pedido vencido, apagado
 * ou fora de `draft`/`awaiting_payment`: a rota responde o mesmo 404 em todos.
 *
 * `review_failed` quando a versão gravada sumiu do registro ou o dado gravado não passa
 * mais no schema dela: bug nosso (como o `preview_failed`), com o `orderId` para o log.
 * Falha do banco não é capturada: sobe para o tratador global da API.
 */
export async function getOrderReview(
  token: string,
  deps: GetOrderReviewDeps,
): Promise<GetOrderReviewResult> {
  const order = await findOrderByToken(token, deps.orders);
  if (!order) return { ok: false, error: 'not_found' };
  if (!REVIEWABLE_STATUSES.includes(order.status)) return { ok: false, error: 'not_found' };
  if (!isAccessible(order, deps.clock.now())) return { ok: false, error: 'not_found' };

  try {
    // A versão gravada, não a mais nova: os campos e rótulos são os do documento que a
    // pessoa vê na prévia.
    const template = deps.templates.get(order.templateId, order.templateVersion);
    if (!template) {
      throw new Error(`Template ${order.templateId} v${order.templateVersion} não registrado.`);
    }
    // Revalida (como o `generate` faz): a tela mostra exatamente o que entra no PDF.
    const values = template.schema.parse(order.formData);
    return {
      ok: true,
      templateId: template.meta.id,
      sections: buildReviewSections(
        template.fields.map((f) => f.meta),
        values,
      ),
      ...(order.status === 'draft' ? { values } : {}),
    };
  } catch (cause) {
    return { ok: false, error: 'review_failed', orderId: order.id, cause };
  }
}

/**
 * Agrupa os campos pelas seções do formulário (`group`), na ordem dos campos.
 * Campos seguidos do mesmo grupo formam uma seção; campos sem grupo seguidos formam
 * uma seção sem rótulo. Aqui não se lança por grupo partido (o build do formulário já
 * barra): a leitura de um pedido nunca deve quebrar por apresentação.
 */
export function buildReviewSections(
  fields: readonly FieldMeta[],
  values: Readonly<Record<string, unknown>>,
): ReviewSection[] {
  const sections: ReviewSection[] = [];
  for (const field of fields) {
    const label = field.group ?? null;
    // `hasOwn`: um opcional ausente chamado "constructor" não pode ler o do protótipo.
    const raw = Object.hasOwn(values, field.name) ? values[field.name] : undefined;
    const item = { label: field.label, value: formatFieldValue(field, raw) };
    const last = sections.at(-1);
    if (last && last.label === label) last.items.push(item);
    else sections.push({ label, items: [item] });
  }
  return sections;
}
