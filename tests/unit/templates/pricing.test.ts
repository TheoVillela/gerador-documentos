import { describe, expect, it } from 'vitest';
import { formatBrl } from '../../../src/domain/format/br';
import { DOCUMENT_PRICE_CENTS } from '../../../src/domain/pricing';
import { templates } from '../../../src/templates';

describe('preço único', () => {
  it('todo documento é R$ 1,99', () => {
    expect(formatBrl(DOCUMENT_PRICE_CENTS)).toBe('R$ 1,99');
  });

  it('todo modelo registrado usa o preço único (nenhum documento com preço próprio)', () => {
    const list = templates.list();
    expect(list.length).toBeGreaterThan(0);
    for (const t of list) {
      expect({ id: t.meta.id, priceCents: t.meta.priceCents }).toEqual({
        id: t.meta.id,
        priceCents: DOCUMENT_PRICE_CENTS,
      });
    }
  });
});
