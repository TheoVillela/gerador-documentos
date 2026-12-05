/**
 * /robots.txt, gerado no build. Só libera os buscadores com PUBLIC_SITE_URL num build de
 * produção (CLOUDFLARE_ENV ausente ou `production`); em qualquer outro caso, `Disallow: /` (regra em src/components/seo.ts).
 */
import type { APIRoute } from 'astro';
import { CLOUDFLARE_ENV } from 'astro:env/server';
import { robotsTxt } from '../components/seo';

export const prerender = true;

// O Content-Type desta Response só vale no `npm run dev`. No build a rota vira arquivo
// estático e, em produção, os assets da Cloudflare escolhem o tipo pela extensão.

export const GET: APIRoute = ({ site }) =>
  new Response(robotsTxt({ site, deployEnv: CLOUDFLARE_ENV }), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
