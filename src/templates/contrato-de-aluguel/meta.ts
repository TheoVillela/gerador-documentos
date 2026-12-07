import type { TemplateMeta } from '../../domain/templates';
import { DOCUMENT_PRICE_CENTS } from '../../domain/pricing';

export const meta: TemplateMeta = {
  id: 'contrato-de-aluguel',
  version: 1,
  name: 'Contrato de aluguel',
  description:
    'Contrato de locação de imóvel residencial ou comercial, conforme a Lei do Inquilinato, com reajuste, garantia e multa.',
  priceCents: DOCUMENT_PRICE_CENTS,
};
