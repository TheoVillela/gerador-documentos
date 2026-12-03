import type { TemplateMeta } from '../../domain/templates';

export const meta: TemplateMeta = {
  id: 'contrato-de-aluguel',
  version: 1,
  name: 'Contrato de aluguel',
  description:
    'Contrato de locação de imóvel residencial ou comercial, conforme a Lei do Inquilinato, com reajuste, garantia e multa.',
  // Provisório: o preço ainda está em aberto (issue #21).
  priceCents: 990,
};
