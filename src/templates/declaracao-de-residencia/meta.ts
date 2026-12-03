import type { TemplateMeta } from '../../domain/templates';

export const meta: TemplateMeta = {
  id: 'declaracao-de-residencia',
  version: 1,
  name: 'Declaração de residência',
  description:
    'Declaração de endereço assinada pelo próprio morador, válida como comprovante conforme a Lei nº 7.115/1983.',
  // Provisório: o preço ainda está em aberto (issue #21).
  priceCents: 990,
};
