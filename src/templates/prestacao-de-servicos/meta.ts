import type { TemplateMeta } from '../../domain/templates';

export const meta: TemplateMeta = {
  id: 'prestacao-de-servicos',
  version: 1,
  name: 'Contrato de prestação de serviços',
  description:
    'Contrato entre contratante e prestador de serviço, com objeto, prazo, valor, obrigações e rescisão, conforme o Código Civil.',
  // Provisório: o preço ainda está em aberto (issue #21).
  priceCents: 990,
};
