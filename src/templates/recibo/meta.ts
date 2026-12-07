import type { TemplateMeta } from '../../domain/templates';
import { DOCUMENT_PRICE_CENTS } from '../../domain/pricing';

export const meta: TemplateMeta = {
  id: 'recibo',
  version: 1,
  name: 'Recibo de pagamento',
  description: 'Recibo simples com valor por extenso, para aluguel, serviço ou venda.',
  priceCents: DOCUMENT_PRICE_CENTS,
};
