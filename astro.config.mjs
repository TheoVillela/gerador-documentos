// @ts-check
import { defineConfig, envField, fontProviders } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';
import react from '@astrojs/react';
import { parseSiteUrl } from './src/components/seo';

/** Chave de site de TESTE do Turnstile (sempre passa). Staging e produção definem a real no build. */
const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA';

// Build de staging/produção (CLOUDFLARE_ENV definido) com a chave de teste publicaria um
// captcha que qualquer robô passa: quebra o build em vez de subir assim.
// Lido de process.env: no CI a variável vem do `env` do passo de build.
const deployEnv = process.env.CLOUDFLARE_ENV;
const siteKey = process.env.PUBLIC_TURNSTILE_SITE_KEY;
if (deployEnv && (!siteKey || siteKey === TURNSTILE_TEST_SITE_KEY)) {
  throw new Error(
    `PUBLIC_TURNSTILE_SITE_KEY must be set to the real site key when building for "${deployEnv}"`,
  );
}

// Origem pública do site (ex.: https://exemplo.com.br), a mesma do SITE_URL do Worker.
// Com ela: canônica, og:url, sitemap com URLs e robots liberado (fora do staging). Sem ela:
// nada disso, e o robots bloqueia tudo. Inválida (sem https, com caminho) quebra o build.
const site = parseSiteUrl(process.env.PUBLIC_SITE_URL);

export default defineConfig({
  // Só definido com PUBLIC_SITE_URL: um `site` de mentira geraria canônicas erradas.
  ...(site ? { site } : {}),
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
  // Sem Markdown com código no site; o Shiki usa estilo inline, que a CSP recusaria.
  markdown: { syntaxHighlight: false },
  env: {
    schema: {
      // Pública por natureza (vai no HTML). Entra no bundle no momento do build.
      PUBLIC_TURNSTILE_SITE_KEY: envField.string({
        context: 'client',
        access: 'public',
        default: TURNSTILE_TEST_SITE_KEY,
      }),
      // Ambiente do build (ex.: staging). Público e lido no build: o robots.txt do staging
      // bloqueia os buscadores (src/pages/robots.txt.ts).
      CLOUDFLARE_ENV: envField.string({ context: 'server', access: 'public', optional: true }),
    },
  },
  // Fontes baixadas NO BUILD e servidas pelo próprio site (/_astro/fonts): o navegador
  // da pessoa nunca fala com o Google (privacidade e CSP sem domínio de terceiro).
  fonts: [
    {
      provider: fontProviders.google(),
      name: 'Manrope',
      cssVariable: '--font-manrope',
      weights: ['400 800'],
      styles: ['normal'],
      subsets: ['latin', 'latin-ext'],
      fallbacks: ['system-ui', 'sans-serif'],
    },
    {
      provider: fontProviders.google(),
      name: 'Instrument Serif',
      cssVariable: '--font-instrument-serif',
      weights: [400],
      styles: ['italic'],
      subsets: ['latin', 'latin-ext'],
      fallbacks: ['Georgia', 'serif'],
    },
  ],
  security: {
    // CSP por página, num <meta> gerado pelo Astro: ele calcula os hashes dos scripts e
    // estilos inline que ele mesmo injeta (ilhas, fontes), que um _headers fixo não teria
    // como acompanhar. O que o <meta> não suporta (frame-ancestors) vai no public/_headers.
    // Diretivas que mudam por página (Turnstile, prévia em blob) ficam no Base.astro.
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "base-uri 'self'",
        "form-action 'self'",
      ],
    },
  },
});
