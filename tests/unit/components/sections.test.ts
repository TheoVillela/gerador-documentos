import { describe, expect, it } from 'vitest';
import { formSections, looseRuns, sectionStepLabel } from '../../../src/components/form/sections';
import type { FieldMeta } from '../../../src/domain/validation/fields';
import { templates } from '../../../src/templates';

/** Campo mínimo para o agrupamento (só `name` e `group` importam aqui). */
function field(name: string, group?: string): FieldMeta {
  return {
    name,
    label: name,
    required: true,
    kind: 'text',
    maxLength: 10,
    ...(group !== undefined ? { group } : {}),
  };
}

/** Forma curta do resultado: seção → [rótulo, etapa, total, nomes]; campo solto → nome. */
function shape(fields: FieldMeta[]) {
  return formSections(fields).map((b) =>
    b.kind === 'field'
      ? b.field.name
      : [b.label, b.step, b.totalSteps, b.fields.map((f) => f.name)],
  );
}

describe('formSections', () => {
  it('campos seguidos com o mesmo grupo formam uma seção, na ordem', () => {
    expect(shape([field('a', 'G1'), field('b', 'G1'), field('c', 'G2')])).toEqual([
      ['G1', 1, 2, ['a', 'b']],
      ['G2', 2, 2, ['c']],
    ]);
  });

  it('template sem nenhum grupo continua uma lista corrida de campos soltos', () => {
    expect(shape([field('a'), field('b'), field('c')])).toEqual(['a', 'b', 'c']);
  });

  it('campos soltos ficam no lugar e não contam como etapa', () => {
    expect(shape([field('a'), field('b', 'G1'), field('c'), field('d', 'G2')])).toEqual([
      'a',
      ['G1', 1, 2, ['b']],
      'c',
      ['G2', 2, 2, ['d']],
    ]);
  });

  it('lista vazia não tem seção', () => {
    expect(formSections([])).toEqual([]);
  });

  it('o mesmo grupo em dois trechos separados é erro de declaração', () => {
    expect(() => formSections([field('a', 'G1'), field('b', 'G2'), field('c', 'G1')])).toThrow(
      'G1',
    );
  });

  it('um campo solto no meio também separa o grupo em dois trechos', () => {
    expect(() => formSections([field('a', 'G1'), field('b'), field('c', 'G1')])).toThrow('G1');
  });

  it('campo solto no começo e no fim fica no lugar, fora das seções', () => {
    expect(shape([field('a'), field('b', 'G1'), field('c', 'G1'), field('d')])).toEqual([
      'a',
      ['G1', 1, 1, ['b', 'c']],
      'd',
    ]);
  });

  it('campo solto entre duas seções não muda a numeração das etapas', () => {
    expect(shape([field('a', 'G1'), field('b'), field('c', 'G2'), field('d', 'G2')])).toEqual([
      ['G1', 1, 2, ['a']],
      'b',
      ['G2', 2, 2, ['c', 'd']],
    ]);
  });

  it('grupo de um campo só vira uma seção de um campo', () => {
    expect(shape([field('a', 'Único')])).toEqual([['Único', 1, 1, ['a']]]);
  });

  it('vários soltos seguidos continuam soltos, um bloco por campo', () => {
    expect(shape([field('a', 'G1'), field('b'), field('c'), field('d')])).toEqual([
      ['G1', 1, 1, ['a']],
      'b',
      'c',
      'd',
    ]);
  });

  it('grupo repetido depois de vários outros grupos também é erro', () => {
    const fields = [field('a', 'G1'), field('b', 'G2'), field('c', 'G3'), field('d', 'G1')];

    expect(() => formSections(fields)).toThrow('Form group "G1" is split');
  });

  it('rótulos que só diferem em maiúsculas são seções diferentes (comparação exata)', () => {
    expect(shape([field('a', 'Pagamento'), field('b', 'pagamento')])).toEqual([
      ['Pagamento', 1, 2, ['a']],
      ['pagamento', 2, 2, ['b']],
    ]);
  });

  it('o total de etapas é o mesmo em todas as seções', () => {
    const blocks = formSections([field('a', 'G1'), field('b', 'G2'), field('c', 'G3')]);

    expect(blocks.map((b) => (b.kind === 'section' ? b.totalSteps : 0))).toEqual([3, 3, 3]);
  });

  it.each(['', '   ', ' G1', 'G1 '])('rótulo inválido %j é erro de declaração', (label) => {
    expect(() => formSections([field('a', label)])).toThrow('invalid label');
  });

  it('rótulo inválido depois de uma seção válida também lança', () => {
    expect(() => formSections([field('a', 'G1'), field('b', 'G1 ')])).toThrow('invalid label');
  });

  it('não altera a lista recebida', () => {
    const fields = [field('a', 'G1'), field('b', 'G1')];
    const copy = structuredClone(fields);
    formSections(fields);
    expect(fields).toEqual(copy);
  });
});

describe('looseRuns', () => {
  const runs = (fields: FieldMeta[]) =>
    looseRuns(formSections(fields)).map((r) => (Array.isArray(r) ? r.map((f) => f.name) : r.label));

  it('campos soltos seguidos viram um trecho só; cada trecho solto fica separado', () => {
    expect(
      runs([field('a'), field('b'), field('c', 'G1'), field('d'), field('e', 'G2'), field('f')]),
    ).toEqual([['a', 'b'], 'G1', ['d'], 'G2', ['f']]);
  });

  it('sem seções, todos os campos num trecho só (a lista corrida de sempre)', () => {
    expect(runs([field('a'), field('b')])).toEqual([['a', 'b']]);
  });

  it('só seções: nenhum trecho solto', () => {
    expect(runs([field('a', 'G1'), field('b', 'G2')])).toEqual(['G1', 'G2']);
  });
});

describe('sectionStepLabel', () => {
  it.each([
    [1, 1, 'Etapa 1 de 1'],
    [2, 4, 'Etapa 2 de 4'],
    [6, 6, 'Etapa 6 de 6'],
    [10, 12, 'Etapa 10 de 12'],
  ])('etapa %i de %i → %j', (step, total, expected) => {
    expect(sectionStepLabel(step, total)).toBe(expected);
  });
});

describe('seções dos documentos registrados', () => {
  const all = templates.list();

  it.each(all.map((t) => [t.meta.id, t] as const))(
    '%s: nenhum grupo repetido em trechos separados',
    (_id, template) => {
      expect(() => formSections(template.fields.map((f) => f.meta))).not.toThrow();
    },
  );

  it.each(['recibo', 'contrato-de-aluguel', 'declaracao-de-residencia', 'prestacao-de-servicos'])(
    '%s: todo campo está dentro de alguma seção (com pelo menos 2 seções)',
    (id) => {
      const template = templates.latest(id);
      expect(template).not.toBeNull();
      const blocks = formSections(template?.fields.map((f) => f.meta) ?? []);

      expect(blocks.every((b) => b.kind === 'section')).toBe(true);
      expect(blocks.length).toBeGreaterThanOrEqual(2);
    },
  );

  it('o recibo tem as seções Quem pagou, Quem recebeu, Pagamento e Assinatura, nesta ordem', () => {
    const blocks = formSections(templates.latest('recibo')?.fields.map((f) => f.meta) ?? []);
    expect(blocks.map((b) => (b.kind === 'section' ? b.label : b.field.name))).toEqual([
      'Quem pagou',
      'Quem recebeu',
      'Pagamento',
      'Assinatura',
    ]);
  });

  it.each([
    [
      'recibo',
      [
        'Etapa 1 de 4 · Quem pagou',
        'Etapa 2 de 4 · Quem recebeu',
        'Etapa 3 de 4 · Pagamento',
        'Etapa 4 de 4 · Assinatura',
      ],
    ],
    [
      'contrato-de-aluguel',
      [
        'Etapa 1 de 6 · Locador (dono do imóvel)',
        'Etapa 2 de 6 · Locatário (inquilino)',
        'Etapa 3 de 6 · Imóvel',
        'Etapa 4 de 6 · Prazo e aluguel',
        'Etapa 5 de 6 · Garantia e multa',
        'Etapa 6 de 6 · Assinatura',
      ],
    ],
    [
      'declaracao-de-residencia',
      [
        'Etapa 1 de 3 · Quem declara',
        'Etapa 2 de 3 · Endereço e finalidade',
        'Etapa 3 de 3 · Assinatura',
      ],
    ],
    [
      'prestacao-de-servicos',
      [
        'Etapa 1 de 5 · Contratante (quem paga)',
        'Etapa 2 de 5 · Contratado (quem presta o serviço)',
        'Etapa 3 de 5 · Serviço e prazo',
        'Etapa 4 de 5 · Pagamento',
        'Etapa 5 de 5 · Assinatura',
      ],
    ],
  ])('%s: legendas "Etapa N de M" na ordem do formulário', (id, expected) => {
    const blocks = formSections(templates.latest(id)?.fields.map((f) => f.meta) ?? []);
    const legends = blocks.flatMap((b) =>
      b.kind === 'section' ? [`${sectionStepLabel(b.step, b.totalSteps)} · ${b.label}`] : [],
    );

    expect(legends).toEqual(expected);
  });

  it.each(all.map((t) => [t.meta.id, t] as const))(
    '%s: todo rótulo de seção é não vazio e sem espaço nas pontas',
    (_id, template) => {
      for (const f of template.fields) {
        if (f.meta.group === undefined) continue;
        expect(f.meta.group.trim()).not.toBe('');
        expect(f.meta.group).toBe(f.meta.group.trim());
      }
    },
  );

  it.each(all.map((t) => [t.meta.id, t] as const))(
    '%s: agrupar não muda a ordem dos campos',
    (_id, template) => {
      const metas = template.fields.map((f) => f.meta);
      const flattened = formSections(metas).flatMap((b) =>
        b.kind === 'section' ? b.fields : [b.field],
      );
      expect(flattened.map((f) => f.name)).toEqual(metas.map((f) => f.name));
    },
  );
});
