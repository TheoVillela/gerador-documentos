import { handle } from '@astrojs/cloudflare/handler';
import { api } from './api/app';
import { handleScheduled } from './scheduled';
import { withPageSecurityHeaders } from './security-headers';

/**
 * Ponto de entrada do Worker (é o `main` no wrangler.jsonc).
 *
 * - /api/*  → Hono (pedidos, webhooks, health)
 * - resto   → Astro (páginas). Só chega aqui o que não é arquivo estático (as páginas são
 *             `prerender`): na prática, o 404. O `_headers` não vale para resposta do Worker,
 *             então os cabeçalhos de segurança das páginas são completados aqui.
 * - cron    → `scheduled` (limpeza de dados vencidos, LGPD; ver src/scheduled.ts)
 */
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return api.fetch(request, env, ctx);
    }
    return withPageSecurityHeaders(await handle(request, env, ctx));
  },

  async scheduled(_controller, env, ctx) {
    // Um cron só (de hora em hora): limpeza dos dados vencidos (48 h sem pagamento, 30 dias pago).
    handleScheduled(env, ctx);
  },
} satisfies ExportedHandler<Env>;
