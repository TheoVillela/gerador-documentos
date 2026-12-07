import { handle } from '@astrojs/cloudflare/handler';
import { api } from './api/app';
import { dispatchScheduled } from './scheduled';
import { withPageSecurityHeaders } from './security-headers';

/**
 * Ponto de entrada do Worker (é o `main` no wrangler.jsonc).
 *
 * - /api/*  → Hono (pedidos, webhooks, health)
 * - resto   → Astro (páginas). Só chega aqui o que não é arquivo estático (as páginas são
 *             `prerender`): na prática, o 404. O `_headers` não vale para resposta do Worker,
 *             então os cabeçalhos de segurança das páginas são completados aqui.
 * - cron    → `scheduled` (limpeza LGPD e alerta de entrega parada; ver src/scheduled.ts)
 */
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return api.fetch(request, env, ctx);
    }
    return withPageSecurityHeaders(await handle(request, env, ctx));
  },

  async scheduled(controller, env, ctx) {
    // De hora em hora: limpeza LGPD. De 5 em 5 min: alerta de pedido pago sem PDF.
    dispatchScheduled(controller.cron, env, ctx);
  },
} satisfies ExportedHandler<Env>;
