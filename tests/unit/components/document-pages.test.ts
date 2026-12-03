import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  documentPageProps,
  documentPaths,
  RESERVED_SLUGS,
} from '../../../src/components/document-pages';
import { templates } from '../../../src/templates';
import { recibo } from '../../../src/templates/recibo';

describe('registro → páginas', () => {
  it('todo template registrado tem uma página com o próprio id', () => {
    const paths = documentPaths(templates.list());

    expect(paths.map((p) => p.params.doc).sort()).toEqual(
      templates
        .list()
        .map((t) => t.meta.id)
        .sort(),
    );
  });

  it('o recibo é a página /recibo, com "modelo de recibo" no título', () => {
    const page = documentPaths(templates.list()).find((p) => p.params.doc === 'recibo');

    expect(page?.props.seoTitle.toLowerCase()).toContain('modelo de recibo');
  });

  it('nenhum documento usa um caminho reservado', () => {
    for (const t of templates.list()) expect(RESERVED_SLUGS).not.toContain(t.meta.id);
  });

  it('id que colide com outra página derruba o build', () => {
    const pedido = { ...recibo, meta: { ...recibo.meta, id: 'pedido' } };

    expect(() => documentPaths([pedido])).toThrow('pedido');
  });

  it.each(RESERVED_SLUGS)('id reservado "%s" derruba o build', (slug) => {
    const colide = { ...recibo, meta: { ...recibo.meta, id: slug } };

    expect(() => documentPaths([colide])).toThrow(slug);
  });

  it('o mesmo id duas vezes derruba o build (duas páginas no mesmo caminho)', () => {
    const outraVersao = { ...recibo, meta: { ...recibo.meta, version: recibo.meta.version + 1 } };

    expect(() => documentPaths([recibo, outraVersao])).toThrow('recibo');
  });

  it('toda página fixa de src/pages está na lista de caminhos reservados', () => {
    const pages = readdirSync(resolve(__dirname, '../../../src/pages'))
      .filter((file) => !file.startsWith('['))
      .map((file) => file.replace(/\.(astro|ts|md)$/, ''));

    for (const page of pages) expect(RESERVED_SLUGS).toContain(page);
  });
});

describe('documentPageProps', () => {
  const props = documentPageProps(recibo);

  it('preço formatado a partir de meta.priceCents', () => {
    expect(props.priceLabel).toBe(
      `R$ ${(recibo.meta.priceCents / 100).toFixed(2).replace('.', ',')}`,
    );
  });

  it('as props são só dados puros (sobrevivem a JSON, como na ilha React)', () => {
    expect(JSON.parse(JSON.stringify(props))).toEqual(props);
  });

  it('leva os metadados de todos os campos, na ordem do formulário', () => {
    expect(props.fields.map((f) => f.name)).toEqual(recibo.fields.map((f) => f.name));
  });

  it('descrição de SEO parte da descrição do documento', () => {
    expect(props.seoDescription.startsWith(recibo.meta.description)).toBe(true);
  });
});
