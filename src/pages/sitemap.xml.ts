/**
 * /sitemap.xml, gerado no build: home, uma página por documento do registro, privacidade
 * e termos. Nunca /pedido nem /api. Sem PUBLIC_SITE_URL, sai vazio (src/components/seo.ts).
 */
import type { APIRoute } from 'astro';
import { sitemapPaths, sitemapXml } from '../components/seo';
import { templates } from '../templates';

export const prerender = true;

// O Content-Type desta Response só vale no `npm run dev`. No build a rota vira arquivo
// estático e, em produção, os assets da Cloudflare escolhem o tipo pela extensão.

export const GET: APIRoute = ({ site }) =>
  new Response(sitemapXml(site, sitemapPaths(templates.list().map((t) => t.meta.id))), {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
