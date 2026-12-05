import { describe, expect, it, vi } from 'vitest';
import { CloudflareRateLimiter } from '../../../src/infra/cloudflare-rate-limiter';

/** Binding falso no formato do Workers Rate Limiting: `limit({ key })` → `{ success }`. */
function binding(success: boolean) {
  return {
    limit: vi.fn<(options: RateLimitOptions) => Promise<{ success: boolean }>>(async () => ({
      success,
    })),
  };
}

describe('CloudflareRateLimiter', () => {
  it('dentro do limite (success: true) → true, repassando a chave no formato { key }', async () => {
    const fake = binding(true);

    const allowed = await new CloudflareRateLimiter(fake).limit('ip:203.0.113.77');

    expect(allowed).toBe(true);
    expect(fake.limit).toHaveBeenCalledExactlyOnceWith({ key: 'ip:203.0.113.77' });
  });

  it('estourou (success: false) → false', async () => {
    expect(await new CloudflareRateLimiter(binding(false)).limit('ip:x')).toBe(false);
  });

  it('binding ausente (config errada no wrangler.jsonc) → rejeita, para o middleware deixar passar', async () => {
    // O tipo diz que o binding existe; na prática, um nome errado no wrangler.jsonc dá undefined.
    const missing = new CloudflareRateLimiter(undefined as unknown as RateLimit);

    await expect(missing.limit('ip:x')).rejects.toBeInstanceOf(TypeError);
  });

  it('binding que falha (rede interna da Cloudflare) → a rejeição chega ao middleware', async () => {
    const failing = { limit: vi.fn(async () => Promise.reject(new Error('internal'))) };

    await expect(new CloudflareRateLimiter(failing).limit('ip:x')).rejects.toThrow('internal');
  });
});
