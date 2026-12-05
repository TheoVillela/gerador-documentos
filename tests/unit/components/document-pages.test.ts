import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  documentPageProps,
  documentPaths,
  RESERVED_SLUGS,
} from '../../../src/components/document-pages';
import { templates } from '../../../src/templates';
import { pageContents } from '../../../src/templates/pages';
import { recibo } from '../../../src/templates/recibo';
import { page as reciboPage } from '../../../src/templates/recibo/page';

describe('registro → páginas', () => {
  it('todo template registrado tem uma página com o próprio id', () => {
    const paths = documentPaths(templates.list(), pageContents);

    expect(paths.map((p) => p.params.doc).sort()).toEqual(
      templates
        .list()
        .map((t) => t.meta.id)
        .sort(),
    );
  });

  it('o recibo é a página /recibo, com "modelo de recibo" no título', () => {
    const page = documentPaths(templates.list(), pageContents).find(
      (p) => p.params.doc === 'recibo',
    );

    expect(page?.props.seoTitle.toLowerCase()).toContain('modelo de recibo');
  });

  it('nenhum documento usa um caminho reservado', () => {
    for (const t of templates.list()) expect(RESERVED_SLUGS).not.toContain(t.meta.id);
  });

  it('id que colide com outra página derruba o build', () => {
    const pedido = { ...recibo, meta: { ...recibo.meta, id: 'pedido' } };

    expect(() => documentPaths([pedido], [{ ...reciboPage, templateId: 'pedido' }])).toThrow(
      'collides',
    );
  });

  it.each(RESERVED_SLUGS)('id reservado "%s" derruba o build', (slug) => {
    const colide = { ...recibo, meta: { ...recibo.meta, id: slug } };

    expect(() => documentPaths([colide], [{ ...reciboPage, templateId: slug }])).toThrow(slug);
  });

  it('o mesmo id duas vezes derruba o build (duas páginas no mesmo caminho)', () => {
    const outraVersao = { ...recibo, meta: { ...recibo.meta, version: recibo.meta.version + 1 } };

    expect(() => documentPaths([recibo, outraVersao], [reciboPage])).toThrow(
      'Duplicate template page: recibo',
    );
  });

  it('toda página fixa de src/pages está na lista de caminhos reservados', () => {
    const pages = readdirSync(resolve(__dirname, '../../../src/pages'))
      .filter((file) => !file.startsWith('['))
      .map((file) => file.replace(/\.(astro|ts|md)$/, ''));

    for (const page of pages) expect(RESERVED_SLUGS).toContain(page);
  });
});

describe('registro de templates ↔ registro de páginas', () => {
  it('cada página leva o texto do próprio documento', () => {
    for (const { params, props } of documentPaths(templates.list(), pageContents)) {
      expect(props.content.templateId).toBe(params.doc);
    }
  });

  it('documento sem texto de página derruba o build', () => {
    expect(() => documentPaths([recibo], [])).toThrow('Missing page content for template: recibo');
  });

  it('texto de página sem documento derruba o build', () => {
    const orfa = { ...reciboPage, templateId: 'documento-que-nao-existe' };

    expect(() => documentPaths([recibo], [reciboPage, orfa])).toThrow(
      'Page content without template: documento-que-nao-existe',
    );
  });

  it('o mesmo documento com dois textos derruba o build', () => {
    expect(() => documentPaths([recibo], [reciboPage, reciboPage])).toThrow(
      'Duplicate page content: recibo',
    );
  });

  it.each([
    ['introdução vazia', { intro: '  ' }],
    ['"Para que serve" sem parágrafo', { purpose: [] }],
    ['"Quando usar" sem item', { whenToUse: [] }],
    ['"O que você vai precisar" com item vazio', { youWillNeed: ['Nome.', ''] }],
    ['pergunta vazia', { faq: [...reciboPage.faq.slice(1), { question: '', answer: 'Algo.' }] }],
  ])('%s derruba o build', (_caso, override) => {
    expect(() => documentPaths([recibo], [{ ...reciboPage, ...override }])).toThrow(
      'Empty page content: recibo',
    );
  });

  it.each([
    ['menos de 3', 2],
    ['mais de 5', 6],
  ])('FAQ com %s perguntas derruba o build', (_caso, count) => {
    const faq = Array.from({ length: count }, (_, i) => ({
      question: `Pergunta ${i}?`,
      answer: 'Resposta.',
    }));

    expect(() => documentPaths([recibo], [{ ...reciboPage, faq }])).toThrow('3 to 5');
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
