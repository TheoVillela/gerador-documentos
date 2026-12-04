import type { ChargeStatus } from '../../../src/domain/payments/payment';
import {
  PaymentProviderError,
  type CreatePixChargeInput,
  type PaymentProvider,
  type PixCharge,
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

  async getCharge(): Promise<ChargeStatus> {
    throw new Error('getCharge is not used by these tests');
  }

  async verifyWebhook(): Promise<null> {
    return null;
  }
}
