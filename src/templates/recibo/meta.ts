import type { TemplateMeta } from '../../domain/templates';

export const meta: TemplateMeta = {
  id: 'recibo',
  version: 1,
  name: 'Recibo de pagamento',
  description: 'Recibo simples com valor por extenso, para aluguel, serviço ou venda.',
  // Provisório: o preço ainda está em aberto (docs/architecture.md, seção 11).
  priceCents: 990,
};
