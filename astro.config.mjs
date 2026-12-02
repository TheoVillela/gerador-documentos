// @ts-check
import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import react from '@astrojs/react';

export default defineConfig({
  // 'server' garante que o Worker (com a API Hono e o cron) seja sempre gerado.
  // Páginas de conteúdo/SEO devem declarar `export const prerender = true`
  // para virarem HTML estático.
  output: 'server',
  // Sem sessões do Astro: o pedido é identificado pelo token, não por cookie.
  // Isso também evita criar um KV "SESSION" que não usamos.
  session: false,
  adapter: cloudflare({
    // Não usamos otimização de imagens; evita o binding IMAGES (Cloudflare Images).
    imageService: 'passthrough',
  }),
  integrations: [react()],
});
