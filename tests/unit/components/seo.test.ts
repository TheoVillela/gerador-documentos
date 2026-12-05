import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  allowsIndexing,
  canonicalUrl,
  parseSiteUrl,
  robotsTxt,
  servedPath,
  sitemapPaths,
  sitemapXml,
} from '../../../src/components/seo';
import { templates } from '../../../src/templates';
import { wranglerEnvNames } from '../../helpers/wrangler-config';

const SITE = 'https://docgen.example';
const ids = templates.list().map((t) => t.meta.id);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Regra do robots.txt que bloqueia o caminho, como os buscadores leem (RFC 9309): cada
 * `Disallow` é um PREFIXO do caminho, `*` casa qualquer sequência e `$` ancora no fim.
 */
function blockingRule(robots: string, path: string): string | undefined {
  return robots
    .split('\n')
    .filter((line) => line.startsWith('Disallow:'))
    .map((line) => line.slice('Disallow:'.length).trim())
    .filter((rule) => rule !== '')
    .find((rule) => {
      const anchored = rule.endsWith('$');
      const body = (anchored ? rule.slice(0, -1) : rule).split('*').map(escapeRegExp).join('.*');
      return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path);
    });
}

describe('parseSiteUrl (PUBLIC_SITE_URL)', () => {
  it.each([undefined, '', '   '])('ausente ou vazia (%j) → sem site', (raw) => {
    expect(parseSiteUrl(raw)).toBeUndefined();
  });

  it.each([
    ['https://docgen.example', 'https://docgen.example'],
    ['https://docgen.example/', 'https://docgen.example'],
    ['  https://www.docgen.example  ', 'https://www.docgen.example'],
    ['http://localhost:4321', 'http://localhost:4321'],
    ['http://127.0.0.1:4321/', 'http://127.0.0.1:4321'],
  ])('aceita a origem %s', (raw, origin) => {
    expect(parseSiteUrl(raw)).toBe(origin);
  });

  it.each([
    ['http fora de localhost', 'http://docgen.example', 'https'],
    ['com caminho', 'https://docgen.example/app', 'origin'],
    ['com query', 'https://docgen.example/?a=1', 'origin'],
    ['com fragmento', 'https://docgen.example/#x', 'origin'],
    ['com credenciais', 'https://user:pass@docgen.example', 'origin'],
    ['outro protocolo', 'ftp://docgen.example', 'https'],
    ['localhost parecido', 'http://localhost.docgen.example', 'https'],
    ['não é URL', 'docgen.example', 'valid URL'],
  ])('%s quebra o build', (_caso, raw, message) => {
    expect(() => parseSiteUrl(raw)).toThrow(message);
  });

  it.each([
    ['maiúsculas viram minúsculas', 'HTTPS://DocGen.Example', 'https://docgen.example'],
    ['porta padrão do https some', 'https://docgen.example:443', 'https://docgen.example'],
    ['porta não padrão fica', 'https://docgen.example:8443/', 'https://docgen.example:8443'],
    ['domínio com acento vira punycode', 'https://ñandú.example', 'https://xn--and-6ma2c.example'],
    ['"?" vazio no fim é ignorado', 'https://docgen.example?', 'https://docgen.example'],
    ['"#" vazio no fim é ignorado', 'https://docgen.example#', 'https://docgen.example'],
    ['localhost em maiúsculas', 'http://LOCALHOST:4321', 'http://localhost:4321'],
    ['IPv6 local', 'http://[::1]:4321', 'http://[::1]:4321'],
  ])('normaliza: %s', (_caso, raw, origin) => {
    expect(parseSiteUrl(raw)).toBe(origin);
  });

  it.each([
    ['só usuário, sem senha', 'https://user@docgen.example', 'origin'],
    ['só senha', 'https://:pass@docgen.example', 'origin'],
    ['barra dupla (caminho "//")', 'https://docgen.example//', 'origin'],
    ['espaço no meio do host', 'https://doc gen.example', 'valid URL'],
    ['entre aspas (copiado de um .env)', '"https://docgen.example"', 'valid URL'],
    ['http em 0.0.0.0 (não é localhost)', 'http://0.0.0.0:4321', 'https'],
    ['http em outro 127.x', 'http://127.0.0.2', 'https'],
    ['localhost com ponto no fim', 'http://localhost.', 'dot'],
    ['host com ponto no fim (outro host para o buscador)', 'https://docgen.example.', 'dot'],
  ])('%s quebra o build', (_caso, raw, message) => {
    expect(() => parseSiteUrl(raw)).toThrow(message);
  });

  it('o que é aceito é sempre uma origem pura, sem barra no fim', () => {
    const accepted = [
      'https://docgen.example/',
      'HTTPS://DocGen.Example:443/',
      'http://localhost:4321/',
      'https://ñandú.example',
    ];
    for (const raw of accepted) {
      const origin = parseSiteUrl(raw);

      expect(origin, raw).toBeDefined();
      expect(new URL(origin ?? '').origin, raw).toBe(origin);
      expect(origin?.endsWith('/'), raw).toBe(false);
    }
  });
});

describe('canonicalUrl', () => {
  it('sem site → sem canônica (nunca uma URL errada)', () => {
    expect(canonicalUrl(undefined, '/recibo')).toBeUndefined();
  });

  it('com site → URL absoluta da página como o site a serve (barra no fim)', () => {
    expect(canonicalUrl(SITE, '/recibo')).toBe('https://docgen.example/recibo/');
    expect(canonicalUrl(new URL(SITE), '/recibo/')).toBe('https://docgen.example/recibo/');
    expect(canonicalUrl(SITE, '/')).toBe('https://docgen.example/');
  });

  it('index.html vira o caminho da pasta', () => {
    expect(canonicalUrl(SITE, '/recibo/index.html')).toBe('https://docgen.example/recibo/');
  });
});

describe('servedPath', () => {
  it.each([
    ['/', '/'],
    ['/recibo', '/recibo/'],
    ['/recibo/', '/recibo/'],
    ['/recibo/index.html', '/recibo/'],
    ['/index.html', '/'],
  ])('%s → %s', (input, expected) => {
    expect(servedPath(input)).toBe(expected);
  });
});

describe('sitemap', () => {
  const xml = sitemapXml(SITE, sitemapPaths(ids));
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1] ?? '');

  it('home, uma URL por documento do registro, privacidade e termos', () => {
    expect(locs).toEqual([
      'https://docgen.example/',
      ...ids.map((id) => `https://docgen.example/${id}/`),
      'https://docgen.example/privacidade/',
      'https://docgen.example/termos/',
    ]);
  });

  it('só URLs absolutas do próprio site', () => {
    for (const loc of locs) expect(new URL(loc).origin).toBe(SITE);
  });

  it('nunca /pedido nem /api', () => {
    expect(xml).not.toContain('/pedido');
    expect(xml).not.toContain('/api');
  });

  it('sem URLs repetidas', () => {
    expect(new Set(locs).size).toBe(locs.length);
  });

  it('XML com o namespace do protocolo de sitemaps', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
  });

  it('sem site → sitemap vazio (válido, sem URL relativa)', () => {
    const empty = sitemapXml(undefined, sitemapPaths(ids));

    expect(empty).toContain('<urlset');
    expect(empty).not.toContain('<url>');
  });

  it('cada URL do sitemap é a canônica da própria página, venha o caminho com ou sem barra', () => {
    for (const id of ids) {
      const loc = `https://docgen.example/${id}/`;

      expect(locs).toContain(loc);
      for (const pathname of [`/${id}`, `/${id}/`, `/${id}/index.html`]) {
        expect(canonicalUrl(SITE, pathname), pathname).toBe(loc);
      }
    }
  });

  it('o site como URL (Astro.site) ou como texto gera o mesmo sitemap', () => {
    expect(sitemapXml(new URL(SITE), sitemapPaths(ids))).toBe(xml);
  });

  it('escapa caracteres especiais do XML', () => {
    expect(sitemapXml(SITE, ['/a&b/'])).toContain('<loc>https://docgen.example/a&amp;b/</loc>');
  });
});

describe('robots.txt', () => {
  const blocksAll = (txt: string) => /^Disallow: \/$/m.test(txt);

  it('produção com site: libera, bloqueia só /api/ e /pedido e aponta o sitemap', () => {
    const txt = robotsTxt({ site: SITE, deployEnv: undefined });

    expect(blocksAll(txt)).toBe(false);
    expect(txt).toContain('Disallow: /api/');
    expect(txt).toContain('Disallow: /pedido');
    expect(txt).toContain('Sitemap: https://docgen.example/sitemap.xml');
  });

  it('CLOUDFLARE_ENV de produção explícito também libera', () => {
    expect(allowsIndexing({ site: SITE, deployEnv: 'production' })).toBe(true);
  });

  it.each([
    ['staging com site', { site: SITE, deployEnv: 'staging' }],
    ['staging sem site', { site: undefined, deployEnv: 'staging' }],
    ['sem site (dev ou sem domínio)', { site: undefined, deployEnv: undefined }],
    ['ambiente desconhecido "preview"', { site: SITE, deployEnv: 'preview' }],
    ['"Staging" com maiúscula', { site: SITE, deployEnv: 'Staging' }],
    ['"production " com espaço', { site: SITE, deployEnv: 'production ' }],
    ['ambiente vazio', { site: SITE, deployEnv: '' }],
  ])('%s: bloqueia tudo e não aponta sitemap', (_caso, options) => {
    const txt = robotsTxt(options);

    expect(allowsIndexing(options)).toBe(false);
    expect(blocksAll(txt)).toBe(true);
    expect(txt).not.toContain('Sitemap:');
  });
});

describe('robots.txt: o que cada regra bloqueia de fato (prefixo, RFC 9309)', () => {
  const production = robotsTxt({ site: SITE, deployEnv: undefined });

  it.each(sitemapPaths(ids))('produção não bloqueia a página pública %s', (path) => {
    expect(blockingRule(production, path)).toBeUndefined();
  });

  it.each(['/pedido', '/pedido/', '/pedido/?x=1', '/api/', '/api/orders', '/api/orders/abc/pdf'])(
    'produção bloqueia a área privada %s',
    (path) => {
      expect(blockingRule(production, path)).toBeDefined();
    },
  );

  it.each(['/pedido-de-demissao/', '/pedidos/', '/pedido2/', '/apice/', '/api-docs/'])(
    'um documento futuro com nome parecido (%s) não fica bloqueado por acidente',
    (path) => {
      expect(blockingRule(production, path)).toBeUndefined();
    },
  );

  it.each(sitemapPaths(ids))('staging bloqueia até a página pública %s', (path) => {
    const staging = robotsTxt({ site: SITE, deployEnv: 'staging' });

    expect(blockingRule(staging, path)).toBe('/');
  });
});

describe('robots.txt × ambientes do wrangler.jsonc', () => {
  it('existe pelo menos o ambiente de staging', () => {
    expect(wranglerEnvNames()).toContain('staging');
  });

  it.each(wranglerEnvNames())(
    'o ambiente "%s" não libera os buscadores (só a produção, o topo do arquivo, libera)',
    (env) => {
      expect(allowsIndexing({ site: SITE, deployEnv: env })).toBe(false);
    },
  );
});

describe('links internos para páginas estáticas', () => {
  const srcDir = resolve(__dirname, '../../../src');
  const files = readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(astro|tsx?)$/.test(file))
    .map((file) => join(srcDir, file));

  /**
   * `href="/x"`, ``href={`/x`}`` e ``location.assign(`/x`)``: caminho interno sem a barra
   * final passaria por um redirecionamento (/recibo → /recibo/). API e assets ficam de fora.
   */
  const LINK = /(?:href=\{?["'`]|location\.assign\(`)(\/[^"'`#?{}$]*)/g;

  it('a varredura encontra os links (senão o teste abaixo passaria vazio)', () => {
    const found = files.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(LINK)]);

    expect(found.length).toBeGreaterThan(5);
  });

  it.each(files.map((file) => [file.slice(srcDir.length + 1), file]))(
    '%s: todo link interno termina com barra',
    (_name, file) => {
      const paths = [...readFileSync(file, 'utf8').matchAll(LINK)].map((m) => m[1] ?? '');
      const bad = paths.filter(
        (path) => path !== '' && !path.endsWith('/') && !/^\/(api|_astro)(\/|$)/.test(path),
      );

      expect(bad).toEqual([]);
    },
  );
});
