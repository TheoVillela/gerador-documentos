import type { RateLimiter, RateLimiters, RateLimitName } from '../../../src/api/rate-limit';

/**
 * Limitador falso: registra as chaves recebidas e responde conforme `mode`.
 * - `allow`: tudo passa; `block`: tudo estoura; `fail`: o limitador "cai" (lança).
 */
export class FakeRateLimiter implements RateLimiter {
  readonly keys: string[] = [];
  mode: 'allow' | 'block' | 'fail' = 'allow';

  async limit(key: string): Promise<boolean> {
    this.keys.push(key);
    if (this.mode === 'fail') throw new TypeError('binding unavailable');
    return this.mode === 'allow';
  }
}

export type FakeRateLimiters = Record<RateLimitName, FakeRateLimiter>;

/** Um limitador falso por nome de `RATE_LIMITS`, todos deixando passar. */
export function fakeRateLimiters(): FakeRateLimiters {
  // Um por um (e não Object.fromEntries): o compilador cobra um limitador novo em RATE_LIMITS.
  const make = () => new FakeRateLimiter();
  return {
    create_order_ip: make(),
    order_read_token: make(),
    order_read_ip: make(),
    order_pdf_token: make(),
    order_pdf_ip: make(),
    checkout_token: make(),
    checkout_ip: make(),
    webhook_ip: make(),
    health_ip: make(),
  };
}

/** Atalho para os testes que não olham o limite: tudo passa. */
export function allowAllRateLimiters(): RateLimiters {
  return fakeRateLimiters();
}
