import type { TemplateMeta } from '../../domain/templates';
import { DOCUMENT_PRICE_CENTS } from '../../domain/pricing';

export const meta: TemplateMeta = {
  id: 'prestacao-de-servicos',
  version: 1,
  name: 'Contrato de prestação de serviços',
  description:
    'Contrato entre contratante e prestador de serviço, com objeto, prazo, valor, obrigações e rescisão, conforme o Código Civil.',
  priceCents: DOCUMENT_PRICE_CENTS,
};
