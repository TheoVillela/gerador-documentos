/**
 * Portas (interfaces) que o domínio precisa do mundo de fora.
 * As implementações (D1, R2, Resend...) ficam em src/infra e são injetadas
 * no composition root (T03). Nos testes, entram fakes.
 * A porta do gateway está em ./payments/provider.ts.
 *
 * Mudança de status não é genérica: cada transição tem o seu método, com
 * compare-and-set no banco (`UPDATE ... WHERE id = ? AND status = <origem>`).
 * Assim não existe caminho para `paid` sem um pagamento confirmado.
 */
import type { Order, OrderStatus } from './orders';
import type { Payment } from './payments/payment';

export interface Clock {
  now(): Date;
}

/**
 * O mínimo que o cron precisa para apagar um pedido (sem dados pessoais).
 * `status` e `pdfKey` são os valores lidos, usados no compare-and-set do apagamento.
 */
export interface ExpiredOrderRef {
  id: string;
  status: OrderStatus;
  pdfKey: string | null;
}

export interface OrderRepository {
  create(order: Order): Promise<void>;
  /**
   * Único jeito de uma rota pública achar um pedido. Aceita o hash do token da aba
   * (`tokenHash`) OU o do link do e-mail (`emailTokenHash`), numa consulta só: quem chama
   * não sabe (nem precisa saber) qual dos dois era, e o "não achou" é o mesmo.
   */
  findByTokenHash(tokenHash: string): Promise<Order | null>;
  /** Só para uso interno (webhook, cron). Rotas públicas usam `findByTokenHash`. */
  findById(id: string): Promise<Order | null>;
  /** `draft → awaiting_payment`. `false` se o pedido não estava em `draft`. */
  markAwaitingPayment(id: string): Promise<boolean>;
  /**
   * Grava o e-mail do checkout, só se o pedido ainda não foi pago nem apagado
   * (`status IN ('draft', 'awaiting_payment')`). `false` se não gravou: assim um
   * checkout atrasado nunca devolve um e-mail a um pedido que a limpeza LGPD já apagou.
   */
  saveCheckoutEmail(id: string, email: string): Promise<boolean>;
  /**
   * Grava o hash do token do link do e-mail, só se ainda for nulo e o pedido estiver pago
   * (`paid`/`delivered`). `false` se não gravou: outro envio já gravou (um e-mail só por
   * pedido, mesmo com dois gatilhos ao mesmo tempo) ou o pedido mudou (ex.: limpeza LGPD).
   */
  setEmailTokenHash(id: string, emailTokenHash: string): Promise<boolean>;
  /** `paid → delivered`, gravando a chave do PDF final. `false` se não estava `paid`. */
  markDelivered(id: string, pdfKey: string): Promise<boolean>;
  /**
   * Pedidos vencidos (mesmo critério de `isExpired` em `orders.ts`: não pago há 48 h
   * ou `expiresAt <= now`) que ainda têm `formData`, `email` ou `pdfKey`.
   * Paginação por id: devolve só ids maiores que `afterId`, em ordem crescente de id.
   * Assim um pedido que falhou (ex.: R2 fora do ar) não volta no lote seguinte da
   * mesma execução, e o cron nunca fica preso nele.
   */
  listExpired(now: Date, limit: number, afterId?: string): Promise<ExpiredOrderRef[]>;
  /**
   * Apaga `formData`, `email`, `pdfKey` e `emailTokenHash` e marca `expired` (LGPD).
   * Ordem no cron: primeiro `FileStorage.delete(pdfKey)`, e só depois do sucesso
   * este método. Na ordem inversa, uma falha deixaria um PDF órfão no storage.
   * Compare-and-set em `status` e `pdfKey` (os valores lidos no `listExpired`): devolve
   * `false` se o pedido mudou nesse meio-tempo (ex.: o Pix foi confirmado, ou a entrega
   * gravou um PDF); o próximo cron reavalia o pedido, e nada pago é apagado antes da hora
   * nem fica PDF sem referência.
   */
  erasePersonalData(expected: ExpiredOrderRef): Promise<boolean>;
}

export type ConfirmPaymentResult =
  /** Pagamento `pending → paid` e pedido `awaiting_payment → paid`, na mesma transação. */
  | 'confirmed'
  /** O pagamento já estava `paid`: webhook repetido, nada a fazer. */
  | 'already_processed'
  /** O pedido não está em `awaiting_payment` (ex.: `expired`): alerta e estorno manual. */
  | 'order_not_payable'
  /** Não existe pagamento com este `providerRef`: alerta (o dinheiro pode ter entrado). */
  | 'unknown_payment'
  /** O pagamento está `failed` ou `refunded`: alerta; o caso de uso decide (tarefa do webhook). */
  | 'payment_not_pending'
  /**
   * O pagamento foi para `paid`, mas o valor dele (`payments.amount_cents`, cópia do
   * `price_cents` feita no checkout) não bate com o `price_cents` do pedido: o pedido NÃO é
   * liberado. Defesa em profundidade (só acontece com bug ou dado mexido): estorno manual.
   */
  | 'price_mismatch';

export interface PaymentRepository {
  create(payment: Payment): Promise<void>;
  /**
   * Grava o pagamento se ainda não existe um com o mesmo `providerRef` (UNIQUE no banco).
   * `false` = outro checkout já gravou essa cobrança (duas requisições simultâneas com a
   * mesma chave de idempotência recebem do gateway a MESMA cobrança): quem chama relê.
   */
  createIfNew(payment: Payment): Promise<boolean>;
  findByProviderRef(providerRef: string): Promise<Payment | null>;
  /** Pagamentos do pedido, do mais antigo para o mais novo. */
  listByOrderId(orderId: string): Promise<Payment[]>;
  /**
   * Operação atômica (no D1, `batch`), idempotente por `providerRef`:
   * - o pagamento vai de `pending` para `paid` (o dinheiro entrou; o registro reflete isso);
   * - o pedido vai de `awaiting_payment` para `paid` na mesma transação, se puder e se o
   *   `price_cents` dele for igual ao `amount_cents` do pagamento.
   * Se o pedido não puder (ex.: `expired`), o pagamento fica `paid` e o resultado é
   * `order_not_payable` (ou `price_mismatch`, se o motivo for o valor): o caso de uso loga
   * erro para estorno manual.
   * Só chame depois de `chargeConfirmsPayment(...)` ser `true`.
   */
  confirmPayment(providerRef: string, paidAt: Date): Promise<ConfirmPaymentResult>;
  /**
   * Entregas paradas: pagamentos `paid` cujo pedido continua `paid` (o PDF não foi entregue)
   * e que foram confirmados até `paidBefore`. Mais antigos primeiro, no máximo `limit`.
   * Só ids e datas: nada pessoal. Um pedido com dois pagamentos pagos (o segundo vira
   * estorno manual) pode aparecer duas vezes; quem chama junta pelo `orderId`.
   */
  listStuckDeliveries(paidBefore: Date, limit: number): Promise<StuckDeliveryRef[]>;
}

/** Pedido pago e ainda não entregue (ver `PaymentRepository.listStuckDeliveries`). */
export interface StuckDeliveryRef {
  orderId: string;
  paidAt: Date;
}

export interface FileStorage {
  /** `key` é gerada por nós (ex.: id do pedido); nunca vem do usuário nem vai para o navegador. */
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  /** Idempotente: apagar uma chave que não existe não é erro. */
  delete(key: string): Promise<void>;
}

/**
 * Anti-bot (Turnstile). A verificação é SEMPRE no servidor: o navegador só
 * entrega o token do desafio, e quem decide é a resposta da Cloudflare.
 * - `ok`: humano provável.
 * - `rejected`: token inválido, vencido, já usado, de outra ação ou de outro site.
 * - `unavailable`: não deu para perguntar (rede, timeout). Quem chama recusa
 *   o pedido mesmo assim (falha fechada), mas com outro código de erro.
 */
export type CaptchaResult = 'ok' | 'rejected' | 'unavailable';

export interface CaptchaVerifier {
  /**
   * `expectedAction`: a ação que o widget declarou (ex.: `create_order`). Token de
   * outra ação, ou emitido para um site fora da lista, é `rejected`.
   */
  verify(token: string, remoteIp: string | null, expectedAction: string): Promise<CaptchaResult>;
}

/**
 * Limitador de requisições (freio de custo; quem decide o que fazer com a resposta é a rota).
 * `true` = dentro do limite. Pode lançar ou demorar: quem chama trata como falha e deixa passar.
 */
export interface RateLimiter {
  limit(key: string): Promise<boolean>;
}

export interface EmailMessage {
  to: string;
  subject: string;
  /** Só o link do pedido; nenhum dado do documento no corpo do e-mail. */
  html: string;
  text: string;
  /**
   * Chave para o provedor não mandar a mesma mensagem duas vezes se a requisição for
   * repetida (ex.: `order-link/<orderId>`). Sem dado pessoal.
   */
  idempotencyKey?: string;
}

export interface Mailer {
  /** Resolve quando o provedor aceitou a mensagem; rejeita em qualquer falha. */
  send(message: EmailMessage): Promise<void>;
}
