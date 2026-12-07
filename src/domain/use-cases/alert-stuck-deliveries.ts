/**
 * Caso de uso: avisar o dono quando um pedido pago não virou entregue em poucos minutos.
 *
 * A entrega normal leva segundos (o webhook confirmado gera o PDF em `waitUntil`). Pedido em
 * `paid` há mais de `STUCK_DELIVERY_MINUTES` quer dizer que a geração falhou ou morreu (CPU,
 * R2 fora do ar) e ninguém tentou de novo: a pessoa pagou e pode estar sem o documento.
 * A reentrega acontece quando ela tenta baixar; este alerta é para o dono não depender de
 * reclamação para saber.
 *
 * Roda no cron de 5 em 5 minutos. O e-mail não tem nada pessoal (só o id do pedido e há
 * quanto tempo está parado) e usa uma chave de idempotência por pedido: o provedor guarda a
 * chave por 24 h, então sai no máximo um e-mail por pedido por dia, mesmo com o cron
 * repetindo. O log (`delivery.stuck`) sai em toda execução, enquanto o pedido estiver parado.
 */
import type { Clock, EmailMessage, Mailer, PaymentRepository } from '../ports';
import { escapeHtml } from './send-order-link';

/** Minutos em `paid` até contar como parado (critério de aceite da observabilidade). */
export const STUCK_DELIVERY_MINUTES = 5;
/** Pedidos lidos por execução: 1 consulta ao D1, qualquer que seja o número. */
export const STUCK_DELIVERY_QUERY_LIMIT = 50;
/** Teto de e-mails por execução: um incidente grande não vira uma enxurrada na caixa do dono. */
export const MAX_ALERT_EMAILS_PER_RUN = 5;

export interface AlertStuckDeliveriesDeps {
  payments: PaymentRepository;
  clock: Clock;
  /** Destino do alerta por e-mail. `null` = só o log (ex.: `ALERT_EMAIL_TO` não configurado). */
  alert: { mailer: Mailer; to: string } | null;
}

export interface StuckDelivery {
  orderId: string;
  paidAt: Date;
  /** Minutos inteiros desde a confirmação do pagamento. */
  stuckMinutes: number;
}

export interface AlertStuckDeliveriesResult {
  /** Pedidos parados, mais antigos primeiro, um por pedido. */
  stuck: StuckDelivery[];
  /** E-mails aceitos pelo provedor nesta execução (repetidos no dia o provedor descarta). */
  emailed: number;
  /** Falhas de envio; `cause` vai para o log só pelo nome. */
  emailFailures: { orderId: string; cause: unknown }[];
  /** A consulta voltou cheia: pode haver mais pedidos parados do que os listados. */
  truncated: boolean;
}

export async function alertStuckDeliveries(
  deps: AlertStuckDeliveriesDeps,
): Promise<AlertStuckDeliveriesResult> {
  const now = deps.clock.now();
  const paidBefore = new Date(now.getTime() - STUCK_DELIVERY_MINUTES * 60_000);
  const refs = await deps.payments.listStuckDeliveries(paidBefore, STUCK_DELIVERY_QUERY_LIMIT);

  // Um pedido com dois pagamentos pagos aparece duas vezes: fica o mais antigo.
  const byOrder = new Map<string, StuckDelivery>();
  for (const ref of refs) {
    if (byOrder.has(ref.orderId)) continue;
    byOrder.set(ref.orderId, {
      orderId: ref.orderId,
      paidAt: ref.paidAt,
      stuckMinutes: Math.floor((now.getTime() - ref.paidAt.getTime()) / 60_000),
    });
  }
  const stuck = [...byOrder.values()];

  let emailed = 0;
  const emailFailures: AlertStuckDeliveriesResult['emailFailures'] = [];
  if (deps.alert) {
    for (const item of stuck.slice(0, MAX_ALERT_EMAILS_PER_RUN)) {
      try {
        await deps.alert.mailer.send(buildStuckDeliveryMessage(deps.alert.to, item));
        emailed++;
      } catch (cause) {
        emailFailures.push({ orderId: item.orderId, cause });
      }
    }
  }

  return {
    stuck,
    emailed,
    emailFailures,
    truncated: refs.length >= STUCK_DELIVERY_QUERY_LIMIT,
  };
}

/**
 * Só o id do pedido e a hora do pagamento: nada do documento, nem o e-mail de quem pagou.
 * O conteúdo é o MESMO em toda execução para o mesmo pedido (nada de "há N min"): o Resend
 * recusa (409) a mesma chave de idempotência com conteúdo diferente, e cada 5 min viraria
 * um falso `alert.email_failed`.
 */
export function buildStuckDeliveryMessage(
  to: string,
  item: Pick<StuckDelivery, 'orderId' | 'paidAt'>,
): EmailMessage {
  const paidAt = item.paidAt.toISOString();
  const lines = [
    `O pedido ${item.orderId} foi pago às ${paidAt} (UTC) e o PDF não foi entregue em ${STUCK_DELIVERY_MINUTES} minutos.`,
    '',
    'O que fazer:',
    `1. No Workers Logs, filtre por order_id = ${item.orderId} e veja delivery.started / delivery.failed / delivery.stuck.`,
    '2. A entrega é refeita quando a pessoa tenta baixar o documento. Se ela não tentar, o PDF não sai sozinho.',
    '3. Se não der para entregar, devolva o Pix pelo painel do Mercado Pago.',
    '',
    'Este alerta se repete no máximo uma vez por dia por pedido.',
  ];
  return {
    to,
    subject: `[DocGen] Pedido pago sem PDF: ${item.orderId}`,
    text: lines.join('\n'),
    html: lines.map((line) => (line ? `<p>${escapeHtml(line)}</p>` : '')).join(''),
    idempotencyKey: `stuck-delivery/${item.orderId}`,
  };
}
