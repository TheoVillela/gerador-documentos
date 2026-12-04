import type { ChargeStatus } from '../../../src/domain/payments/payment';
import {
  PaymentProviderError,
  type CreatePixChargeInput,
  type PaymentProvider,
  type PixCharge,
  type WebhookRequest,
  type WebhookVerification,
} from '../../../src/domain/payments/provider';

/**
 * Gateway falso. Como o de verdade, a mesma `idempotencyKey` devolve a MESMA cobrança
 * (é o que torna o clique duplo seguro). Registra as chamadas para o teste conferir.
 */
export class FakePaymentProvider implements PaymentProvider {
  readonly name = 'mercadopago' as const;
  readonly calls: CreatePixChargeInput[] = [];
  /** Quando definido, `createPixCharge` rejeita com este erro. */
  failWith: Error | null = null;
  /**
   * Quando `true`, a PRÓXIMA chamada cria a cobrança (e a guarda pela chave) mas rejeita com
   * este timeout: imita a resposta perdida depois de o gateway já ter criado o Pix.
   */
  loseNextResponse = false;
  /** Quando definido, toda cobrança NOVA nasce com este vencimento (ex.: já vencida). */
  forceExpiresAt: Date | null = null;
  /** Base do vencimento do Pix (o teste aponta para o relógio falso). */
  now: () => Date = () => new Date();
  private readonly byKey = new Map<string, PixCharge>();
  private seq = 0;

  async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    this.calls.push(structuredClone(input));
    if (this.failWith) throw this.failWith;
    const cached = this.byKey.get(input.idempotencyKey);
    if (cached) return structuredClone(cached);
    this.seq++;
    const charge: PixCharge = {
      providerRef: `ORDTEST${this.seq}`,
      pixCopyPaste: `00020126BRCODEFICTICIO${this.seq}6304ABCD`,
      qrCodePngBase64: `iVBORw0KGgo${this.seq}AAAA`,
      expiresAt:
        this.forceExpiresAt ?? new Date(this.now().getTime() + input.expiresInMinutes * 60 * 1000),
    };
    this.byKey.set(input.idempotencyKey, charge);
    if (this.loseNextResponse) {
      this.loseNextResponse = false;
      throw new PaymentProviderError('timeout');
    }
    return structuredClone(charge);
  }

  /**
   * O que a "API" responde em `getCharge`, por `providerRef`: a cobrança ou um erro a lançar.
   * Ref sem entrada → `http_error` 404, como o gateway.
   */
  readonly charges = new Map<string, ChargeStatus | Error>();
  /** `providerRef` de cada `getCharge`, em ordem. */
  readonly getChargeCalls: string[] = [];
  /** O que `verifyWebhook` devolve (padrão: recusa tudo). */
  webhookResult: WebhookVerification = { ok: false, reason: 'secret_missing' };
  readonly webhookRequests: WebhookRequest[] = [];

  async getCharge(providerRef: string): Promise<ChargeStatus> {
    this.getChargeCalls.push(providerRef);
    const charge = this.charges.get(providerRef);
    if (charge === undefined) throw new PaymentProviderError('http_error', 404);
    if (charge instanceof Error) throw charge;
    return structuredClone(charge);
  }

  async verifyWebhook(request: WebhookRequest): Promise<WebhookVerification> {
    this.webhookRequests.push(structuredClone(request));
    return this.webhookResult;
  }
}
