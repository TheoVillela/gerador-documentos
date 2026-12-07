import type { TemplateMeta } from '../../domain/templates';
import { DOCUMENT_PRICE_CENTS } from '../../domain/pricing';

export const meta: TemplateMeta = {
  id: 'declaracao-de-residencia',
  version: 1,
  name: 'Declaração de residência',
  description:
    'Declaração de endereço assinada pelo próprio morador, com base na Lei nº 7.115/1983.',
  priceCents: DOCUMENT_PRICE_CENTS,
};
