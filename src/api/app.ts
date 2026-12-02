import { Hono } from 'hono';

/**
 * API do site (tudo que começa com /api).
 * Fica separada do Astro para poder ser testada sozinha com `api.request(...)`.
 */
export const api = new Hono<{ Bindings: Env }>().basePath('/api');

// Health check simples. Na tarefa de observabilidade ele passa a checar D1 e R2.
api.get('/health', (c) => c.json({ status: 'ok' }));

api.notFound((c) => c.json({ error: 'not_found' }, 404));
