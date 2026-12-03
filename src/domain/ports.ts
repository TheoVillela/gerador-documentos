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
import type { Order } from './orders';
import type { Payment } from './payments/payment';

export interface Clock {
  now(): Date;
}

/** O mínimo que o cron precisa para apagar um pedido (sem dados pessoais). */
export interface ExpiredOrderRef {
  id: string;
  pdfKey: string | null;
}

export interface OrderRepository {
  create(order: Order): Promise<void>;
  /** Único jeito de uma rota pública achar um pedido. */
  findByTokenHash(tokenHash: string): Promise<Order | null>;
  /** Só para uso interno (webhook, cron). Rotas públicas usam `findByTokenHash`. */
  findById(id: string): Promise<Order | null>;
  /** `draft → awaiting_payment`. `false` se o pedido não estava em `draft`. */
  markAwaitingPayment(id: string): Promise<boolean>;
  /** `paid → delivered`, gravando a chave do PDF final. `false` se não estava `paid`. */
  markDelivered(id: string, pdfKey: string): Promise<boolean>;
  /** Pedidos com `expiresAt <= now` que ainda têm `formData`, `email` ou `pdfKey`. */
  listExpired(now: Date, limit: number): Promise<ExpiredOrderRef[]>;
  /**
   * Apaga `formData`, `email` e `pdfKey` e marca `expired` (LGPD).
   * Ordem no cron: primeiro `FileStorage.delete(pdfKey)`, e só depois do sucesso
   * este método. Na ordem inversa, uma falha deixaria um PDF órfão no storage.
   * Compare-and-set em `expectedPdfKey` (o valor lido no `listExpired`): devolve
   * `false` se o PDF mudou nesse meio-tempo (ex.: entrega gravou um PDF); o próximo
   * cron pega o pedido de novo, e nenhum PDF fica sem referência.
   */
  erasePersonalData(id: string, expectedPdfKey: string | null): Promise<boolean>;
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
  | 'payment_not_pending';

export interface PaymentRepository {
  create(payment: Payment): Promise<void>;
  findByProviderRef(providerRef: string): Promise<Payment | null>;
  /**
   * Operação atômica (no D1, `batch`), idempotente por `providerRef`:
   * - o pagamento vai de `pending` para `paid` (o dinheiro entrou; o registro reflete isso);
   * - o pedido vai de `awaiting_payment` para `paid` na mesma transação, se puder.
   * Se o pedido não puder (ex.: `expired`), o pagamento fica `paid` e o resultado é
   * `order_not_payable`: o caso de uso loga erro para estorno manual.
   * Só chame depois de `chargeConfirmsPayment(...)` ser `true`.
   */
  confirmPayment(providerRef: string, paidAt: Date): Promise<ConfirmPaymentResult>;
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

export interface EmailMessage {
  to: string;
  subject: string;
  /** Só o link do pedido; nenhum dado do documento no corpo do e-mail. */
  html: string;
  text: string;
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}
