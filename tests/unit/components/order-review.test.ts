/**
 * "Confira seus dados" na tela da prévia: leitura da resposta e desenho só com textContent.
 * Documento falso (o projeto não tem jsdom): só `createElement`, `appendChild`,
 * `className` e `textContent`. Se o código usasse `innerHTML`, o falso não teria o campo.
 */
import { describe, expect, it } from 'vitest';
import {
  isPlainPrimaryClick,
  parseOrderReview,
  renderReviewSections,
  type ReviewSectionView,
} from '../../../src/components/order/review';

class FakeNode {
  className = '';
  textContent: string | null = null;
  readonly children: FakeNode[] = [];
  constructor(readonly tag: string) {}
  appendChild(node: FakeNode) {
    this.children.push(node);
    return node;
  }
}

const fakeDocument = { createElement: (tag: string) => new FakeNode(tag) };

/** Estrutura do nó para comparar: tag, texto e filhos. */
function shape(node: FakeNode): unknown {
  return node.children.length > 0
    ? { tag: node.tag, children: node.children.map(shape) }
    : { tag: node.tag, text: node.textContent };
}

const SECTIONS: ReviewSectionView[] = [
  {
    label: 'Quem pagou',
    items: [
      { label: 'Nome', value: '<img src=x onerror=alert(1)>' },
      { label: 'CPF ou CNPJ', value: 'Não informado' },
    ],
  },
  { label: null, items: [{ label: 'Descrição', value: 'linha 1\nlinha 2' }] },
];

describe('parseOrderReview', () => {
  const ok = { templateId: 'recibo', sections: SECTIONS, values: { amount: 1 } };

  it('resposta no formato → visão da tela', () => {
    expect(parseOrderReview(ok)).toEqual(ok);
  });

  it('sem values (awaiting_payment) → visão com values null', () => {
    const semValues = { templateId: ok.templateId, sections: ok.sections };
    expect(parseOrderReview(semValues)).toEqual({ ...semValues, values: null });
  });

  it.each([
    ['null', null],
    ['array', []],
    ['sem templateId', { ...ok, templateId: undefined }],
    ['sections não é lista', { ...ok, sections: {} }],
    ['values não é objeto', { ...ok, values: [] }],
    ['seção sem items', { ...ok, sections: [{ label: 'x' }] }],
    ['rótulo da seção numérico', { ...ok, sections: [{ label: 1, items: [] }] }],
    ['valor numérico', { ...ok, sections: [{ label: null, items: [{ label: 'a', value: 1 }] }] }],
    ['item nulo', { ...ok, sections: [{ label: null, items: [null] }] }],
  ])('%s → null', (_, body) => {
    expect(parseOrderReview(body)).toBeNull();
  });
});

describe('renderReviewSections', () => {
  it('um bloco por seção: h3 (se tem nome) + dl com div > dt/dd; texto vira texto, não HTML', () => {
    const nodes = renderReviewSections(
      fakeDocument as unknown as Pick<Document, 'createElement'>,
      SECTIONS,
    ) as unknown as FakeNode[];

    expect(nodes.map(shape)).toEqual([
      {
        tag: 'div',
        children: [
          { tag: 'h3', text: 'Quem pagou' },
          {
            tag: 'dl',
            children: [
              {
                tag: 'div',
                children: [
                  { tag: 'dt', text: 'Nome' },
                  { tag: 'dd', text: '<img src=x onerror=alert(1)>' },
                ],
              },
              {
                tag: 'div',
                children: [
                  { tag: 'dt', text: 'CPF ou CNPJ' },
                  { tag: 'dd', text: 'Não informado' },
                ],
              },
            ],
          },
        ],
      },
      {
        tag: 'div',
        children: [
          {
            tag: 'dl',
            children: [
              {
                tag: 'div',
                children: [
                  { tag: 'dt', text: 'Descrição' },
                  { tag: 'dd', text: 'linha 1\nlinha 2' },
                ],
              },
            ],
          },
        ],
      },
    ]);
    expect(nodes.every((n) => n.className === 'order__review-section')).toBe(true);
  });
});

describe('isPlainPrimaryClick', () => {
  const plain = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };

  it('botão principal sem modificador → true', () => {
    expect(isPlainPrimaryClick(plain)).toBe(true);
  });

  it.each([
    ['meio', { button: 1 }],
    ['direito', { button: 2 }],
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
  ])('%s → false', (_, change) => {
    expect(isPlainPrimaryClick({ ...plain, ...change })).toBe(false);
  });
});
