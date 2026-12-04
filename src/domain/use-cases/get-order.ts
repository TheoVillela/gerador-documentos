/**
 * Caso de uso: consultar o pedido pelo token do link.
 * Devolve só o que a tela precisa, sem dado pessoal (nada de `formData` nem `email`).
 */
import { isExpired, retentionDeadline, type Order, type OrderStatus } from '../orders';
import type { Clock, OrderRepository } from '../ports';
import { hashToken, isValidTokenFormat } from '../token';

export interface OrderSummary {
  status: OrderStatus;
  templateId: string;
  templateVersion: number;
  priceCents: number;
  /** Prazo real de retenção: 48 h após a criação se não pago, `expiresAt` se pago. */
  expiresAt: Date;
}

export interface GetOrderDeps {
  orders: OrderRepository;
  clock: Clock;
}

/** Busca o pedido completo pelo token. `null` para token mal formado OU inexistente. */
export async function findOrderByToken(
  token: string,
  orders: OrderRepository,
): Promise<Order | null> {
  // Formato antes do hash (que lança) e do banco: lixo não custa uma consulta.
  if (!isValidTokenFormat(token)) return null;
  return orders.findByTokenHash(await hashToken(token));
}

/**
 * `null` quando o token é mal formado ou não existe: a rota responde o mesmo 404
 * nos dois casos, para não revelar se um pedido existe.
 */
export async function getOrderSummary(
  token: string,
  deps: GetOrderDeps,
): Promise<OrderSummary | null> {
  const order = await findOrderByToken(token, deps.orders);
  if (!order) return null;
  return {
    // Venceu o prazo (48 h sem pagamento ou 30 dias pago) mas o cron ainda não limpou:
    // para a tela, já está expirado.
    status: isExpired(order, deps.clock.now()) ? 'expired' : order.status,
    templateId: order.templateId,
    templateVersion: order.templateVersion,
    priceCents: order.priceCents,
    expiresAt: retentionDeadline(order),
  };
}
