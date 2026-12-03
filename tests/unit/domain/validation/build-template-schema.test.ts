import { describe, expect, it } from 'vitest';
import {
  buildTemplateSchema,
  dateField,
  textField,
} from '../../../../src/domain/validation/fields';

const fields = [
  textField({ name: 'name', label: 'Nome', maxLength: 20 }),
  dateField({ name: 'start', label: 'Início' }),
  dateField({ name: 'end', label: 'Fim' }),
] as const;

const valid = { name: 'Ana', start: '2026-01-01', end: '2026-02-01' };

describe('buildTemplateSchema', () => {
  it('sem check: valida os campos e recusa chave extra', () => {
    const schema = buildTemplateSchema(fields);

    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });

  it('com check: a regra entre campos aparece no campo indicado', () => {
    const schema = buildTemplateSchema(fields, (data, ctx) => {
      if (data.end < data.start) {
        ctx.addIssue({ code: 'custom', path: ['end'], message: 'Fim antes do início.' });
      }
    });

    const result = schema.safeParse({ ...valid, end: '2025-12-31' });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => [i.path, i.message])).toEqual([
      [['end'], 'Fim antes do início.'],
    ]);
  });

  it('o check recebe os dados já normalizados', () => {
    const seen: unknown[] = [];
    const schema = buildTemplateSchema(fields, (data) => {
      seen.push(data.name);
    });

    schema.parse({ ...valid, name: '  Ana  ' });

    expect(seen).toEqual(['Ana']);
  });
});
