/**
 * Gateway Pix: Mercado Pago, pela Orders API (`/v1/orders`), com `fetch` puro (sem SDK).
 *
 * Por que a Orders API: a documentação diz que a Payments API (`/v1/payments`) "não
 * receberá novas funcionalidades" e recomenda a Orders API para integrações novas.
 * Docs (lidas em 04/12/2026):
 * - criar: https://www.mercadopago.com.br/developers/pt/reference/orders/online-payments/create/post
 * - status: https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/status/order-status
 *
 * O que nunca sai daqui: o Access Token, o corpo da resposta do gateway e o e-mail de quem
 * paga. Erro vira `PaymentProviderError` com código e status HTTP, e só isso vai para o log.
 */
import type { ChargeStatus, PaymentStatus } from '../../domain/payments/payment';
import {
  PaymentProviderError,
  type CreatePixChargeInput,
  type PaymentProvider,
  type PixCharge,
  type WebhookRequest,
  type WebhookVerification,
} from '../../domain/payments/provider';
import type { AppEnvironment } from '../environment';
import { log } from '../log';
import { ORDER_ID_PATTERN, verifyMercadoPagoSignature } from './mercadopago-webhook';

const API_BASE = 'https://api.mercadopago.com';

/** O código copia e cola tem algumas centenas de caracteres; acima disto é resposta estranha. */
const MAX_COPY_PASTE_LENGTH = 1024;
/** O PNG do QR tem poucos KB em base64; o teto evita guardar e mandar ao navegador um lixo enorme. */
const MAX_QR_BASE64_LENGTH = 100_000;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Prefixo que só credencial de TESTE tem (produtos antigos do Mercado Pago). Na Orders API o
 * Access Token de teste começa com `APP_USR`, igual ao de produção ("Nestas integrações, o
 * Access Token de teste começa com o prefixo APP_USR", docs de credenciais, lidas em
 * 05/12/2026: https://www.mercadopago.com.br/developers/pt/docs/your-integrations/credentials).
 * Então o prefixo só dá uma regra segura num sentido: `TEST-` em produção é sempre erro;
 * `APP_USR` não diz nada e passa em qualquer ambiente.
 */
const TEST_TOKEN_PREFIX = 'TEST-';

/**
 * Nome "mágico" do pagador no sandbox: no teste de Pix da Orders API, a cobrança criada com
 * `payer.first_name` = `APRO` é aprovada sozinha depois de um tempo (não dá para pagar o QR de
 * teste com app de banco). Docs (lidas em 07/12/2026):
 * https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/integration-test/pix
 * Só letras maiúsculas e curto: é um código de teste, nunca o nome de uma pessoa.
 */
const TEST_PAYER_FIRST_NAME_PATTERN = /^[A-Z]{2,10}$/;

export interface MercadoPagoOptions {
  /** `MERCADOPAGO_ACCESS_TOKEN` (de teste no sandbox, de produção em produção). */
  accessToken: string;
  /** Em `production`, token com prefixo de teste conta como ausente (500 + log). */
  environment: AppEnvironment;
  /**
   * `MERCADOPAGO_WEBHOOK_SECRET`: assinatura secreta da aplicação (Suas integrações →
   * Webhooks). Sem ela, todo webhook é recusado.
   */
  webhookSecret?: string;
  /**
   * `MERCADOPAGO_TEST_PAYER_FIRST_NAME` (só staging/dev, ex.: `APRO`): vai em
   * `payer.first_name` para o sandbox decidir o resultado da cobrança. Em produção, definida
   * conta como erro de configuração: o checkout falha (500 + log) em vez de mandar um nome
   * de teste ao gateway real.
   */
  testPayerFirstName?: string;
  timeoutMs?: number;
  /** Injetável para teste; no Worker é o `fetch` global. */
  fetch?: typeof fetch;
  /**
   * Injetável para teste: base do vencimento quando o gateway não devolve a data e
   * relógio da janela do `ts` da assinatura do webhook.
   */
  now?: () => Date;
}

export class MercadoPagoProvider implements PaymentProvider {
  readonly name = 'mercadopago' as const;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(private readonly options: MercadoPagoOptions) {
    // Embrulhado numa função: o `fetch` global chamado como método desta instância lança
    // "Illegal invocation" no workerd (mesmo cuidado do TurnstileVerifier).
    this.fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.now = options.now ?? (() => new Date());
  }

  async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    const amount = centsToDecimal(input.amountCents);
    const testPayerFirstName = this.testPayerFirstName();
    const body = {
      type: 'online',
      processing_mode: 'automatic',
      external_reference: input.orderId,
      // CONFERIR NO SANDBOX: se a Orders API aceita `description` neste nível (senão, 400).
      description: input.description,
      total_amount: amount,
      payer: {
        email: input.payerEmail,
        ...(testPayerFirstName ? { first_name: testPayerFirstName } : {}),
      },
      transactions: {
        payments: [
          {
            amount,
            payment_method: { id: 'pix', type: 'bank_transfer' },
            // CONFERIR NO SANDBOX: posição e formato aceitos do `expiration_time` (ISO 8601)
            // e se a resposta traz `date_of_expiration` (conferido em `expirationOf`).
            expiration_time: `PT${input.expiresInMinutes}M`,
          },
        ],
      },
    };
    const requestedAt = this.now();
    const json = await this.request('POST', '/v1/orders', body, input.idempotencyKey);
    return parsePixCharge(json, requestedAt, input.expiresInMinutes, input.amountCents);
  }

  async getCharge(providerRef: string): Promise<ChargeStatus> {
    // O id vai na URL: só o formato esperado (nada de `../` ou `?`).
    if (!ORDER_ID_PATTERN.test(providerRef)) throw new PaymentProviderError('invalid_response');
    const json = await this.request('GET', `/v1/orders/${providerRef}`);
    const status = parseChargeStatus(json);
    // A resposta tem de ser da order que pedimos.
    if (status.providerRef !== providerRef) throw new PaymentProviderError('invalid_response');
    return status;
  }

  /**
   * Assinatura `x-signature` (HMAC-SHA256, ver `mercadopago-webhook.ts`). Devolve o
   * `data.id` assinado. Só autentica o aviso: quem confirma o pagamento é o caso de uso,
   * consultando `getCharge`. Sem o segredo (erro de deploy), recusa tudo com
   * `secret_missing`, que a rota loga; as outras rotas seguem funcionando.
   */
  async verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
    return verifyMercadoPagoSignature(request, this.options.webhookSecret ?? '', this.now());
  }

  /**
   * O nome de teste do pagador, validado a cada cobrança (como o token: no construtor, um
   * erro derrubaria todas as rotas). Vazio = não manda `first_name`.
   */
  private testPayerFirstName(): string | undefined {
    const value = (this.options.testPayerFirstName ?? '').trim();
    if (!value) return undefined;
    if (this.options.environment === 'production') {
      // Mesmo evento da trava do token (um alerta só); `error` diz qual das duas disparou.
      log.error({
        event: 'config.test_credential',
        component: 'mercadopago',
        error: 'test_payer_first_name',
      });
      throw new Error('MERCADOPAGO_TEST_PAYER_FIRST_NAME is set in production');
    }
    if (!TEST_PAYER_FIRST_NAME_PATTERN.test(value)) {
      // O valor não vai para o log: só qual configuração está errada.
      log.error({
        event: 'config.invalid',
        component: 'mercadopago',
        error: 'test_payer_first_name_format',
      });
      throw new Error('MERCADOPAGO_TEST_PAYER_FIRST_NAME must be 2 to 10 uppercase letters');
    }
    return value;
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<unknown> {
    // Sem segredo é erro de deploy: lança (500 + log) só nas rotas que usam o gateway.
    // No construtor derrubaria toda requisição, inclusive o /api/health.
    if (!this.options.accessToken) throw new Error('MERCADOPAGO_ACCESS_TOKEN is not configured');
    if (
      this.options.environment === 'production' &&
      this.options.accessToken.startsWith(TEST_TOKEN_PREFIX)
    ) {
      log.error({
        event: 'config.test_credential',
        component: 'mercadopago',
        error: 'test_access_token',
      });
      throw new Error('MERCADOPAGO_ACCESS_TOKEN is a test credential in production');
    }

    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.accessToken}`,
      accept: 'application/json',
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (idempotencyKey !== undefined) headers['x-idempotency-key'] = idempotencyKey;

    let response: Response;
    try {
      response = await this.fetch(`${API_BASE}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      throw new PaymentProviderError(
        name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network',
      );
    }
    if (!response.ok) {
      // O corpo do erro pode repetir o que mandamos (e-mail): não é lido nem logado.
      await response.body?.cancel();
      throw new PaymentProviderError('http_error', response.status);
    }
    try {
      return await response.json();
    } catch {
      throw new PaymentProviderError('invalid_response', response.status);
    }
  }
}

/** 990 → "9.90" (a API recebe valor decimal em texto). */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new RangeError('amount must be a positive integer number of cents');
  }
  const reais = Math.floor(cents / 100);
  return `${reais}.${String(cents % 100).padStart(2, '0')}`;
}

/** "9.90", "9.9", "10" ou 9.9 → 990. `null` se não for um valor não negativo com até 2 casas. */
export function decimalToCents(value: unknown): number | null {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string') return null;
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function parsePixCharge(
  json: unknown,
  requestedAt: Date,
  expiresInMinutes: number,
  amountCents: number,
): PixCharge {
  const order = asRecord(json);
  const payment = firstPayment(order);
  // O valor, quando vier, tem de ser o que pedimos: o código Pix cobraria outro valor e o
  // webhook nunca confirmaria (valor pago != price_cents). Melhor falhar agora (502).
  for (const value of [order?.total_amount, payment?.amount]) {
    const cents = optionalCents(value);
    if (cents !== null && cents !== amountCents) throw new PaymentProviderError('invalid_response');
  }
  const method = asRecord(payment?.payment_method);
  const id = order?.id;
  const copyPaste = method?.qr_code;
  const qr = method?.qr_code_base64;

  if (typeof id !== 'string' || !ORDER_ID_PATTERN.test(id)) {
    throw new PaymentProviderError('invalid_response');
  }
  if (
    typeof copyPaste !== 'string' ||
    copyPaste.length === 0 ||
    copyPaste.length > MAX_COPY_PASTE_LENGTH ||
    // Só caracteres visíveis (o BR Code é ASCII): nada de controle nem quebra de linha.
    !/^[\x20-\x7E]+$/.test(copyPaste)
  ) {
    throw new PaymentProviderError('invalid_response');
  }
  // O QR é opcional (a tela mostra só o copia e cola), mas, se vier, tem de ser base64 limpo:
  // ele vai para um `data:image/png;base64,...` no navegador.
  const qrPngBase64 =
    typeof qr === 'string' &&
    qr.length > 0 &&
    qr.length <= MAX_QR_BASE64_LENGTH &&
    BASE64_PATTERN.test(qr)
      ? qr
      : null;

  return {
    providerRef: id,
    pixCopyPaste: copyPaste,
    qrCodePngBase64: qrPngBase64,
    expiresAt: expirationOf(order, payment, requestedAt, expiresInMinutes),
  };
}

/**
 * Folga para diferença de relógio entre nós e o gateway ao conferir `date_of_expiration`.
 */
const EXPIRATION_CLOCK_TOLERANCE_MS = 60 * 1000;

/**
 * Vencimento do Pix:
 * - `date_of_expiration`, se vier: aceito se não passar do que pedimos (agora + validade +
 *   tolerância). Depois disso é RECUSADO (`invalid_response` → 502): um Pix que sobrevive ao
 *   pedido (retenção de 48 h) recebe dinheiro sem documento para entregar;
 * - senão, `created_date` da order + validade. Importa quando a chave de idempotência devolve
 *   uma order antiga (ex.: nova tentativa depois de um timeout): contar de agora mostraria
 *   como válido um Pix que já morreu;
 * - sem nenhuma das duas, agora + validade (contado de antes da chamada: erra para menos).
 * Nunca depois de agora + validade.
 */
function expirationOf(
  order: Record<string, unknown> | null,
  payment: Record<string, unknown> | null,
  requestedAt: Date,
  expiresInMinutes: number,
): Date {
  const validityMs = expiresInMinutes * 60 * 1000;
  const latest = requestedAt.getTime() + validityMs;
  const reported = parseDate(payment?.date_of_expiration);
  if (reported) {
    if (reported.getTime() > latest + EXPIRATION_CLOCK_TOLERANCE_MS) {
      throw new PaymentProviderError('invalid_response');
    }
    return reported;
  }
  const created = parseDate(order?.created_date);
  const fromCreated = created ? created.getTime() + validityMs : latest;
  return new Date(Math.min(fromCreated, latest));
}

/**
 * Status da order → nosso status. Conservador: só vira `paid` o que a documentação diz
 * que é pago; status desconhecido fica `pending` (o webhook tenta de novo depois).
 * CONFERIR no teste do sandbox (#13) os nomes exatos dos status finais:
 * https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-management/status/order-status
 */
const REFUNDED = new Set(['refunded']);
const FAILED = new Set(['cancelled', 'canceled', 'expired', 'failed', 'rejected']);
const PAID_ORDER = new Set(['processed']);
const PAID_PAYMENT = new Set(['processed', 'approved']);

export function mapStatus(orderStatus: unknown, paymentStatus: unknown): PaymentStatus {
  const order = typeof orderStatus === 'string' ? orderStatus : '';
  const payment = typeof paymentStatus === 'string' ? paymentStatus : '';
  if (REFUNDED.has(order) || REFUNDED.has(payment)) return 'refunded';
  if (FAILED.has(order) || FAILED.has(payment)) return 'failed';
  if (PAID_ORDER.has(order) || PAID_PAYMENT.has(payment)) return 'paid';
  return 'pending';
}

function parseChargeStatus(json: unknown): ChargeStatus {
  const order = asRecord(json);
  const payment = firstPayment(order);
  const id = order?.id;
  if (typeof id !== 'string' || !payment) throw new PaymentProviderError('invalid_response');

  // CONFERIR NO SANDBOX (checklist do deploy em produção): se `paid_amount` vem na order paga.
  // Valor: o pago de fato (`paid_amount`), se vier; senão o do pagamento. O total da order,
  // quando vier, tem de bater com o do pagamento (senão não sabemos qual vale).
  const amount = decimalToCents(payment.amount);
  const paid = optionalCents(payment.paid_amount);
  const total = optionalCents(order?.total_amount);
  if (amount === null) throw new PaymentProviderError('invalid_response');
  if (total !== null && total !== amount) throw new PaymentProviderError('invalid_response');

  const status = mapStatus(order?.status, payment.status);
  const approvedAt = parseDate(payment.date_approved) ?? parseDate(order?.last_updated_date);
  return {
    providerRef: id,
    status,
    amountCents: paid ?? amount,
    paidAt: status === 'paid' ? approvedAt : null,
  };
}

function firstPayment(order: Record<string, unknown> | null): Record<string, unknown> | null {
  const payments = asRecord(order?.transactions)?.payments;
  return Array.isArray(payments) ? asRecord(payments[0]) : null;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

/** Campo opcional em valor: ausente/`null` → `null`; presente mas ilegível → resposta inválida. */
function optionalCents(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const cents = decimalToCents(value);
  if (cents === null) throw new PaymentProviderError('invalid_response');
  return cents;
}
