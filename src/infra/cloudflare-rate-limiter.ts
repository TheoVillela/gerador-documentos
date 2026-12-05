import type { RateLimiter } from '../domain/ports';

/**
 * Limitador sobre o binding Workers Rate Limiting (`ratelimits` no wrangler.jsonc).
 * Docs: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
 * No `wrangler dev` e nos testes de integração o Miniflare simula o binding localmente.
 * Binding ausente (config errada) lança aqui e o middleware deixa passar com log `error`.
 */
export class CloudflareRateLimiter implements RateLimiter {
  constructor(private readonly binding: RateLimit) {}

  async limit(key: string): Promise<boolean> {
    const { success } = await this.binding.limit({ key });
    return success;
  }
}
