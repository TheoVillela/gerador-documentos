/**
 * Regras puras de SEO: origem do site, URL canônica, robots.txt e sitemap.xml.
 * Sem imports do Astro: o `astro.config.mjs` usa `parseSiteUrl` no build e os testes
 * de unidade chamam tudo direto.
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Lê `PUBLIC_SITE_URL` (a origem pública do site, ex.: https://exemplo.com.br).
 * Ausente ou vazia → `undefined` (dev, ou enquanto não há domínio: sem canônica e com
 * robots bloqueando tudo). Inválida → lança, para o build quebrar em vez de publicar
 * canônicas e sitemap apontando para um endereço errado.
 */
export function parseSiteUrl(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`PUBLIC_SITE_URL is not a valid URL: ${value}`);
  }
  // "exemplo.com.br." (com ponto no fim) é outro host para o navegador e o buscador: as
  // canônicas e o sitemap sairiam num endereço que não é o do site.
  if (url.hostname.endsWith('.')) {
    throw new Error(`PUBLIC_SITE_URL must not end the host with a dot: ${value}`);
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(`PUBLIC_SITE_URL must use https (http only for localhost): ${value}`);
  }
  // Só a origem: um caminho viraria prefixo de todas as canônicas (e o site não mora num subcaminho).
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      `PUBLIC_SITE_URL must be an origin, without path, query or credentials: ${value}`,
    );
  }
  return url.origin;
}

/**
 * Caminho como o site o serve. O build gera `/<pagina>/index.html` e os assets da
 * Cloudflare (html_handling "auto-trailing-slash") redirecionam `/recibo` para
 * `/recibo/`: a canônica e o sitemap apontam para a URL final, que responde 200.
 */
export function servedPath(pathname: string): string {
  const path = pathname.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  return path.endsWith('/') ? path : `${path}/`;
}

/** URL canônica da página, ou `undefined` sem a origem do site (nunca uma URL errada). */
export function canonicalUrl(site: URL | string | undefined, pathname: string): string | undefined {
  if (!site) return undefined;
  return new URL(servedPath(pathname), site).href;
}

/** Páginas públicas que entram no sitemap. Nunca `/pedido` (privada, `noindex`) nem `/api`. */
export function sitemapPaths(documentIds: readonly string[]): string[] {
  return ['/', ...documentIds.map((id) => `/${id}`), '/privacidade', '/termos'].map(servedPath);
}

const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Sem a origem do site, o sitemap sai vazio (válido, sem URL nenhuma): a rota é estática
 * e existe sempre, e um sitemap com URLs relativas seria inválido. Nesse caso o robots
 * bloqueia tudo e nem aponta para ele.
 */
export function sitemapXml(site: URL | string | undefined, paths: readonly string[]): string {
  const urls = site
    ? paths.map((path) => `  <url><loc>${escapeXml(new URL(path, site).href)}</loc></url>`)
    : [];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}

export interface RobotsOptions {
  /** Origem do site (`site` do Astro). */
  site: URL | string | undefined;
  /** `CLOUDFLARE_ENV` do build (`staging`; ausente = produção ou dev). */
  deployEnv: string | undefined;
}

/** Ambientes de build que podem ser indexados: ausente (build de produção pelo topo do wrangler) ou `production`. */
const INDEXABLE_ENVS: ReadonlySet<string | undefined> = new Set([undefined, 'production']);

/**
 * Só libera os buscadores num build com domínio e de produção. Allowlist: um ambiente
 * novo ou escrito diferente ("Staging", "preview") bloqueia, em vez de vazar para a busca.
 */
export function allowsIndexing({ site, deployEnv }: RobotsOptions): boolean {
  return Boolean(site) && INDEXABLE_ENVS.has(deployEnv);
}

/**
 * Em qualquer dúvida, bloqueia tudo: o staging é uma cópia do site e, indexado, concorreria
 * com o domínio real. Bloquear por engano é visível e inofensivo; o contrário, não.
 */
export function robotsTxt(options: RobotsOptions): string {
  if (!allowsIndexing(options) || !options.site) {
    return ['User-agent: *', 'Disallow: /', ''].join('\n');
  }
  return [
    'User-agent: *',
    'Disallow: /api/',
    // A página do pedido, com e sem a barra. Não "Disallow: /pedido": a regra é por prefixo e
    // bloquearia também um documento futuro como /pedido-de-demissao.
    'Disallow: /pedido/',
    'Disallow: /pedido$',
    '',
    `Sitemap: ${new URL('/sitemap.xml', options.site).href}`,
    '',
  ].join('\n');
}
