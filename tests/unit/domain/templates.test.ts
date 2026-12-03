import { describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  defineTemplate,
  type RenderOptions,
  type TemplateMeta,
} from '../../../src/domain/templates';
import {
  cpfField,
  dateField,
  optional,
  textField,
  type FormData,
} from '../../../src/domain/validation/fields';

const meta: TemplateMeta = {
  id: 'contrato-teste',
  version: 1,
  name: 'Contrato de teste',
  description: 'Documento fictício para testes',
  priceCents: 1490,
};

const fields = [
  textField({ name: 'name', label: 'Nome', maxLength: 50 }),
  cpfField({ name: 'cpf', label: 'CPF' }),
  dateField({ name: 'start', label: 'Início' }),
  dateField({ name: 'end', label: 'Fim' }),
  optional(textField({ name: 'notes', label: 'Observações', maxLength: 50 })),
] as const;

type Data = FormData<typeof fields>;

const createdAt = new Date('2026-12-03T12:00:00Z');

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // "%PDF"

/** Template fictício com regra entre campos: fim não pode ser antes do início. */
function makeTemplate(
  render = vi.fn<(data: Data, options: RenderOptions) => Promise<Uint8Array>>(async () => PDF),
) {
  const template = defineTemplate({
    meta,
    fields,
    check: (data, ctx) => {
      if (data.end < data.start) {
        ctx.addIssue({
          code: 'custom',
          path: ['end'],
          message: 'O fim deve ser depois do início.',
        });
      }
    },
    render,
  });
  return { template, render };
}

const validInput = {
  name: '  Ana Souza Fictícia ',
  cpf: '529.982.247-25',
  start: '2026-01-01',
  end: '2026-12-31',
  notes: '',
};

describe('defineTemplate', () => {
  it('expõe meta e fields como foram declarados', () => {
    const { template } = makeTemplate();

    expect(template.meta).toBe(meta);
    expect(template.fields).toBe(fields);
  });

  it('monta o schema a partir dos campos (normaliza e recusa chave extra)', () => {
    const { template } = makeTemplate();

    expect(template.schema.parse(validInput)).toMatchObject({ cpf: '52998224725' });
    expect(template.schema.safeParse({ ...validInput, extra: 1 }).success).toBe(false);
  });

  it('o erro do check aparece no campo indicado em path', () => {
    const { template } = makeTemplate();

    const result = template.schema.safeParse({ ...validInput, end: '2025-12-31' });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ path: ['end'], message: 'O fim deve ser depois do início.' }),
    ]);
  });

  it('o check não roda quando um campo é inválido (não vê dado cru)', () => {
    const check = vi.fn();
    const template = defineTemplate({ meta, fields, check, render: async () => PDF });

    template.schema.safeParse({ ...validInput, cpf: '529.982.247-26' });

    expect(check).not.toHaveBeenCalled();
  });

  it('funciona sem check', () => {
    const template = defineTemplate({ meta, fields, render: async () => PDF });

    expect(template.schema.safeParse({ ...validInput, end: '2025-12-31' }).success).toBe(true);
  });
});

describe('generate', () => {
  it('com entrada inválida lança ZodError e não chama o render', async () => {
    const { template, render } = makeTemplate();

    await expect(
      template.generate({ ...validInput, cpf: '529.982.247-26' }, { watermark: true, createdAt }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(render).not.toHaveBeenCalled();
  });

  it('com o check falhando lança ZodError e não chama o render', async () => {
    const { template, render } = makeTemplate();

    await expect(
      template.generate({ ...validInput, end: '2025-12-31' }, { watermark: false, createdAt }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(render).not.toHaveBeenCalled();
  });

  it('com chave extra lança ZodError e não chama o render', async () => {
    const { template, render } = makeTemplate();

    await expect(
      template.generate({ ...validInput, isAdmin: true }, { watermark: true, createdAt }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(render).not.toHaveBeenCalled();
  });

  it('com entrada válida chama o render com os dados normalizados', async () => {
    const { template, render } = makeTemplate();

    await template.generate(validInput, { watermark: true, createdAt });

    expect(render).toHaveBeenCalledOnce();
    expect(render.mock.calls[0][0]).toEqual({
      name: 'Ana Souza Fictícia',
      cpf: '52998224725',
      start: '2026-01-01',
      end: '2026-12-31',
      notes: undefined,
    });
  });

  it.each([true, false])('repassa as opções ao render (watermark: %s)', async (watermark) => {
    const { template, render } = makeTemplate();

    await template.generate(validInput, { watermark, createdAt });

    expect(render.mock.calls[0][1]).toEqual({ watermark, createdAt });
  });

  it('devolve os bytes gerados pelo render', async () => {
    const { template } = makeTemplate();

    const pdf = await template.generate(validInput, { watermark: false, createdAt });

    expect(pdf).toBe(PDF);
  });

  it('não altera o objeto de entrada', async () => {
    const { template } = makeTemplate();
    const input = { ...validInput };

    await template.generate(input, { watermark: true, createdAt });

    expect(input).toEqual(validInput);
  });
});
