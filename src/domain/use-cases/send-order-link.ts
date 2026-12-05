/**
 * Caso de uso: mandar por e-mail o link do pedido pago.
 *
 * Problema: no banco fica só o hash do token da aba (regra do projeto), e o webhook, que é
 * quando o pagamento entra, não recebe o token. Então o e-mail leva um SEGUNDO token, gerado
 * aqui, com só o hash gravado em `emailTokenHash`. Os dois abrem o mesmo pedido, com o mesmo
 * prazo, e somem juntos na limpeza LGPD.
 *
 * Um e-mail só por pedido: o hash é gravado com compare-and-set "só se nulo" ANTES de enviar.
 * Quem perde (webhook repetido, dois gatilhos ao mesmo tempo) não envia. O preço disso: se o
 * envio falhar depois de gravar, não há segunda tentativa (fica o log; a pessoa ainda tem a
 * aba aberta e o mesmo prazo).
 *
 * A mensagem não leva nada do documento nem o nome de ninguém: só o link e o prazo.
 */
import { isAccessible, PAID_STATUSES, retentionDeadline } from '../orders';
import type { Clock, EmailMessage, Mailer, OrderRepository } from '../ports';
import { generateToken, hashToken } from '../token';

export interface SendOrderLinkDeps {
  orders: OrderRepository;
  mailer: Mailer;
  clock: Clock;
  /** Origem do site, validada na montagem das deps (ex.: `https://docgen.com.br`). */
  siteUrl: string;
  /** Injetável para teste. Padrão: `generateToken` (32 bytes de `crypto.getRandomValues`). */
  newToken?: () => string;
}

export type SendOrderLinkResult =
  | { outcome: 'sent' }
  /** Pedido inexistente, não pago, vencido, sem dados ou sem e-mail: nada a mandar. */
  | { outcome: 'not_eligible' }
  /** Outro envio já gravou o token do e-mail (ou o pedido mudou no meio): não manda de novo. */
  | { outcome: 'already_sent' }
  /** O provedor recusou ou não respondeu. `cause` vai para o log só pelo nome/código. */
  | { outcome: 'failed'; cause: unknown };

/** Não diz "está pronto": o e-mail sai antes da geração do PDF (ver src/api/webhooks.ts). */
export const ORDER_LINK_SUBJECT = 'Pagamento confirmado: o link do seu documento DocGen';

/** `orderId` é sempre um id interno (do pagamento confirmado), nunca vem do usuário. */
export async function sendOrderLink(
  orderId: string,
  deps: SendOrderLinkDeps,
): Promise<SendOrderLinkResult> {
  const order = await deps.orders.findById(orderId);
  if (!order) return { outcome: 'not_eligible' };
  if (!PAID_STATUSES.includes(order.status)) return { outcome: 'not_eligible' };
  if (!isAccessible(order, deps.clock.now()) || order.email === null) {
    return { outcome: 'not_eligible' };
  }
  if (order.emailTokenHash !== null) return { outcome: 'already_sent' };

  const token = (deps.newToken ?? generateToken)();
  // O hash valida o formato do token (lança se o gerador devolver lixo).
  const stored = await deps.orders.setEmailTokenHash(order.id, await hashToken(token));
  if (!stored) return { outcome: 'already_sent' };

  const message = buildOrderLinkMessage({
    to: order.email,
    link: orderLink(deps.siteUrl, token),
    deadline: retentionDeadline(order),
    orderId: order.id,
  });
  try {
    await deps.mailer.send(message);
  } catch (cause) {
    return { outcome: 'failed', cause };
  }
  return { outcome: 'sent' };
}

/**
 * Link do pedido com o token no fragmento (`#`): o navegador nunca o manda ao servidor.
 * `/pedido/` com barra: é a URL que a página estática responde sem redirecionamento.
 */
export function orderLink(siteUrl: string, token: string): string {
  return `${siteUrl.replace(/\/+$/, '')}/pedido/#${token}`;
}

export interface OrderLinkMessageInput {
  to: string;
  link: string;
  deadline: Date;
  orderId: string;
}

/**
 * Texto + HTML. O HTML escapa tudo o que é interpolado, mesmo o que nós montamos (link e
 * data): se um dia entrar algo de fora, a marcação continua nossa.
 */
export function buildOrderLinkMessage(input: OrderLinkMessageInput): EmailMessage {
  const deadline = formatDeadline(input.deadline);
  const text = [
    'Olá,',
    '',
    'Seu pagamento foi confirmado.',
    '',
    'Seu documento fica disponível neste link:',
    input.link,
    '',
    `O link fica disponível até ${deadline}. Depois disso, o documento e os seus dados são apagados.`,
    '',
    'Este link é pessoal: quem tiver o link consegue baixar o documento. Não o encaminhe.',
    '',
    'Se você não fez este pedido, ignore este e-mail.',
    '',
    'DocGen',
  ].join('\n');

  const link = escapeHtml(input.link);
  const html = [
    '<!doctype html>',
    '<html lang="pt-BR"><body style="font-family:Arial,sans-serif;line-height:1.5;color:#1a1a1a">',
    '<p>Olá,</p>',
    '<p>Seu pagamento foi confirmado.</p>',
    `<p>Seu documento fica disponível neste link: <a href="${link}">abrir o meu documento</a></p>`,
    `<p style="font-size:13px;color:#555">Se o link não abrir, copie este endereço no navegador:<br>${link}</p>`,
    `<p>O link fica disponível até ${escapeHtml(deadline)}. Depois disso, o documento e os seus dados são apagados.</p>`,
    '<p>Este link é pessoal: quem tiver o link consegue baixar o documento. Não o encaminhe.</p>',
    '<p style="font-size:13px;color:#555">Se você não fez este pedido, ignore este e-mail.</p>',
    '<p>DocGen</p>',
    '</body></html>',
  ].join('\n');

  return {
    to: input.to,
    subject: ORDER_LINK_SUBJECT,
    text,
    html,
    // O mesmo pedido nunca gera duas mensagens no provedor, mesmo se a requisição repetir.
    idempotencyKey: `order-link/${input.orderId}`,
  };
}

/** "03/01/2027 às 12:00 (horário de Brasília)". Fuso fixo: o servidor roda em UTC. */
export function formatDeadline(date: Date): string {
  const timeZone = 'America/Sao_Paulo';
  const day = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone,
  }).format(date);
  const time = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  }).format(date);
  return `${day} às ${time} (horário de Brasília)`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
