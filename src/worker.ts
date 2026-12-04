import { handle } from '@astrojs/cloudflare/handler';
import { api } from './api/app';
import { handleScheduled } from './scheduled';

/**
 * Ponto de entrada do Worker (é o `main` no wrangler.jsonc).
 *
 * - /api/*  → Hono (pedidos, webhooks, health)
 * - resto   → Astro (páginas)
 * - cron    → `scheduled` (limpeza de dados vencidos, LGPD; ver src/scheduled.ts)
 */
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return api.fetch(request, env, ctx);
    }
    return handle(request, env, ctx);
  },

  async scheduled(_controller, env, ctx) {
    // Um cron só (de hora em hora): limpeza dos dados vencidos (48 h sem pagamento, 30 dias pago).
    handleScheduled(env, ctx);
  },
} satisfies ExportedHandler<Env>;
