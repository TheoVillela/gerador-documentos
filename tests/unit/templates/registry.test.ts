import { describe, expect, it } from 'vitest';
import { defineTemplate, type TemplateMeta } from '../../../src/domain/templates';
import { textField } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';
import { createRegistry } from '../../../src/templates/registry';

/** Template fictício: só os metadados importam para o registro. */
function fakeTemplate(overrides: Partial<TemplateMeta> = {}) {
  return defineTemplate({
    meta: {
      id: 'recibo-teste',
      version: 1,
      name: 'Recibo de teste',
      description: 'Documento fictício para testes',
      priceCents: 990,
      ...overrides,
    },
    fields: [textField({ name: 'name', label: 'Nome', maxLength: 50 })],
    render: async () => new Uint8Array(),
  });
}

describe('createRegistry', () => {
  describe('consulta', () => {
    it('latest devolve a maior versão do documento', () => {
      const v1 = fakeTemplate({ version: 1 });
      const v2 = fakeTemplate({ version: 2 });
      const registry = createRegistry([v1, v2]);

      expect(registry.latest('recibo-teste')).toBe(v2);
    });

    it('latest escolhe a maior versão mesmo quando ela vem antes na lista', () => {
      const v1 = fakeTemplate({ version: 1 });
      const v3 = fakeTemplate({ version: 3 });
      const v2 = fakeTemplate({ version: 2 });
      const registry = createRegistry([v3, v1, v2]);

      expect(registry.latest('recibo-teste')).toBe(v3);
    });

    it('get devolve a versão exata pedida (pedido antigo usa a versão que comprou)', () => {
      const v1 = fakeTemplate({ version: 1 });
      const v2 = fakeTemplate({ version: 2 });
      const registry = createRegistry([v1, v2]);

      expect(registry.get('recibo-teste', 1)).toBe(v1);
      expect(registry.get('recibo-teste', 2)).toBe(v2);
    });

    it('get devolve null para versão que não existe', () => {
      const registry = createRegistry([fakeTemplate({ version: 1 })]);

      expect(registry.get('recibo-teste', 2)).toBeNull();
    });

    it('latest e get devolvem null para documento desconhecido', () => {
      const registry = createRegistry([fakeTemplate()]);

      expect(registry.latest('contrato-aluguel')).toBeNull();
      expect(registry.get('contrato-aluguel', 1)).toBeNull();
    });

    it('list devolve só a última versão de cada documento', () => {
      const reciboV1 = fakeTemplate({ id: 'recibo-teste', version: 1 });
      const reciboV2 = fakeTemplate({ id: 'recibo-teste', version: 2 });
      const declaracao = fakeTemplate({ id: 'declaracao-teste', version: 1 });
      const registry = createRegistry([reciboV2, declaracao, reciboV1]);

      const list = registry.list();

      expect(list).toHaveLength(2);
      expect(list).toEqual(expect.arrayContaining([reciboV2, declaracao]));
    });

    it('list devolve uma cópia (alterar o array não altera o registro)', () => {
      const registry = createRegistry([fakeTemplate()]);

      registry.list().pop();

      expect(registry.list()).toHaveLength(1);
    });

    it('aceita o preço mínimo de 1 centavo', () => {
      expect(() => createRegistry([fakeTemplate({ priceCents: 1 })])).not.toThrow();
    });
  });

  describe('validação na subida', () => {
    it('lança quando há dois templates com o mesmo id e versão', () => {
      expect(() => createRegistry([fakeTemplate(), fakeTemplate()])).toThrow(
        'Duplicate template: recibo-teste@1',
      );
    });

    it.each(['Recibo', 'recibo_teste', '-recibo', 'recibo-', 'recibo--teste', 'recibo teste', ''])(
      'lança quando o id não é um slug (%j)',
      (id) => {
        expect(() => createRegistry([fakeTemplate({ id })])).toThrow('Invalid template id');
      },
    );

    it.each([0, -1, 1.5, Number.NaN])('lança quando a versão é inválida (%s)', (version) => {
      expect(() => createRegistry([fakeTemplate({ version })])).toThrow('Invalid template version');
    });

    it.each([0, -1, 9.9, Number.NaN])('lança quando o preço é inválido (%s)', (priceCents) => {
      expect(() => createRegistry([fakeTemplate({ priceCents })])).toThrow(
        'Invalid template price',
      );
    });
  });
});

describe('registro da aplicação (src/templates)', () => {
  it('sobe sem erro e lista os documentos registrados', () => {
    expect(templates.list().map((t) => t.meta.id)).toEqual([
      'recibo',
      'contrato-de-aluguel',
      'declaracao-de-residencia',
      'prestacao-de-servicos',
    ]);
  });
});
