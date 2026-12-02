import { describe, expect, it } from 'vitest';
import { api } from '../../src/api/app';

describe('GET /api/health', () => {
  it('responde 200 com status ok', async () => {
    const res = await api.request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('rota desconhecida em /api responde 404 em JSON', async () => {
    const res = await api.request('/api/nao-existe');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});
