import { describe, expect, it } from 'vitest';
import { toFormData } from '../../../src/components/form/form-data';
import {
  cpfField,
  dateField,
  integerField,
  moneyField,
  optional,
  selectField,
  textField,
  textareaField,
} from '../../../src/domain/validation/fields';

const fields = [
  textField({ name: 'name', label: 'Nome', maxLength: 50 }),
  optional(cpfField({ name: 'doc', label: 'CPF' })),
  moneyField({ name: 'amount', label: 'Valor' }),
  integerField({ name: 'day', label: 'Dia', min: 1, max: 31 }),
  dateField({ name: 'date', label: 'Data' }),
  selectField({ name: 'kind', label: 'Tipo', options: [{ value: 'a', label: 'A' }] }),
  textareaField({ name: 'notes', label: 'Obs', maxLength: 100 }),
].map((f) => f.meta);

describe('toFormData', () => {
  it('converte cada tipo para o que a API espera', () => {
    const data = toFormData(fields, {
      name: 'Ana Ficticia',
      doc: '529.982.247-25',
      amount: '1.234,56',
      day: '10',
      date: '2026-12-03',
      kind: 'a',
      notes: 'linha 1\nlinha 2',
    });

    expect(data).toEqual({
      name: 'Ana Ficticia',
      doc: '529.982.247-25',
      amount: 123_456,
      day: 10,
      date: '2026-12-03',
      kind: 'a',
      notes: 'linha 1\nlinha 2',
    });
  });

  it('campo vazio ou só com espaços é omitido (obrigatório ou opcional)', () => {
    expect(toFormData(fields, { name: '   ', doc: '', amount: '', day: ' ' })).toEqual({});
  });

  it('campo ausente nos valores é omitido', () => {
    expect(toFormData(fields, {})).toEqual({});
  });

  it('dinheiro que não converte vai como texto (o schema responde "Valor inválido.")', () => {
    expect(toFormData(fields, { amount: '1500.50' })).toEqual({ amount: '1500.50' });
  });

  it('inteiro que não converte vai como texto', () => {
    expect(toFormData(fields, { day: '10,5' })).toEqual({ day: '10,5' });
    expect(toFormData(fields, { day: '9'.repeat(30) })).toEqual({ day: '9'.repeat(30) });
  });

  it('inteiro com espaços em volta vira número', () => {
    expect(toFormData(fields, { day: ' 7 ' })).toEqual({ day: 7 });
  });

  it('não inclui chave que não é campo do documento', () => {
    expect(toFormData(fields, { extra: 'x', name: 'Ana' })).toEqual({ name: 'Ana' });
  });

  it('texto vai como digitado (a normalização é do schema)', () => {
    expect(toFormData(fields, { name: '  Ana  ' })).toEqual({ name: '  Ana  ' });
  });
});
