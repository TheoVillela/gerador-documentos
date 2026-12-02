import { handle } from '@astrojs/cloudflare/handler';
import { api } from './api/app';

/**
 * Ponto de entrada do Worker (é o `main` no wrangler.jsonc).
 *
 * - /api/*  → Hono (pedidos, webhooks, health)
 * - resto   → Astro (páginas)
 * - cron    → `scheduled` (limpeza de dados vencidos, LGPD)
 */
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return api.fetch(request, env, ctx);
    }
    return handle(request, env, ctx);
  },

  async scheduled(controller) {
    // TODO (backlog): apagar dados pessoais e PDFs com mais de 30 dias.
    console.log(JSON.stringify({ level: 'info', event: 'cron.tick', cron: controller.cron }));
  },
} satisfies ExportedHandler<Env>;
