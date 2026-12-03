import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApi } from '../../src/api/app';
import { createTestPlatform } from './helpers/d1';

describe('GET /api/health com as dependências reais (buildDeps, D1 e R2 no workerd)', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;

  beforeAll(async () => {
    platform = await createTestPlatform();
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  it('responde 200 quando D1 e R2 estão de pé', async () => {
    const api = createApi(); // composition root de verdade

    const res = await api.request('/api/health', {}, platform.env);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('responde 503 com files quando o bucket R2 falha (D1 real continua ok)', async () => {
    const api = createApi();
    const bucketQuebrado = {
      head: () => Promise.reject(new Error('R2 indisponível')),
    } as unknown as R2Bucket;
    const env = { ...platform.env, FILES: bucketQuebrado };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await api.request('/api/health', {}, env);

    consoleError.mockRestore();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'error', failed: ['files'] });
  });
});
