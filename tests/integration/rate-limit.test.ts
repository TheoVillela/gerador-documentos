import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { rateLimitSettings } from '../helpers/wrangler-config';
import { createTestPlatform } from './helpers/d1';

/**
 * Binding Workers Rate Limiting de verdade (simulado pelo Miniflare no workerd local), lido do
 * wrangler.jsonc pelo buildDeps: confere que o nome do binding, o limite e a ligação com a
 * rota estão certos de ponta a ponta.
 */
describe('rate limit com o binding real (buildDeps + Miniflare)', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;

  beforeAll(async () => {
    platform = await createTestPlatform();
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  it('GET /api/health: passa até o limite por IP, depois 429; outro IP segue livre', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = createApi();
    const health = (ip: string) =>
      api.request('/api/health', { headers: { 'cf-connecting-ip': ip } }, platform.env);
    // O limite vem do wrangler.jsonc, a única fonte do número.
    const { limit } = rateLimitSettings('health_ip');

    const statuses: number[] = [];
    for (let i = 0; i < limit; i++) statuses.push((await health('192.0.2.10')).status);
    const over = await health('192.0.2.10');
    const otherIp = await health('192.0.2.11');

    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ error: 'rate_limited' });
    expect(otherIp.status).toBe(200);
    vi.restoreAllMocks();
  });
});
