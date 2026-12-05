import { describe, expect, it } from 'vitest';
import { formatFieldValue, NOT_INFORMED } from '../../../../src/domain/format/field-value';
import {
  cepField,
  cnpjField,
  cpfField,
  cpfOrCnpjField,
  dateField,
  integerField,
  moneyField,
  optional,
  selectField,
  textareaField,
  textField,
  type FieldMeta,
} from '../../../../src/domain/validation/fields';

/* Dados fictícios: CPF/CNPJ com dígito válido, sem relação com pessoas reais. */
const meta = {
  text: textField({ name: 'nome', label: 'Nome', maxLength: 120 }).meta,
  textarea: textareaField({ name: 'desc', label: 'Descrição', maxLength: 500 }).meta,
  cpf: cpfField({ name: 'cpf', label: 'CPF' }).meta,
  cnpj: cnpjField({ name: 'cnpj', label: 'CNPJ' }).meta,
  cpfOrCnpj: cpfOrCnpjField({ name: 'doc', label: 'CPF ou CNPJ' }).meta,
  cep: cepField({ name: 'cep', label: 'CEP' }).meta,
  money: moneyField({ name: 'valor', label: 'Valor' }).meta,
  date: dateField({ name: 'data', label: 'Data' }).meta,
  integer: integerField({ name: 'meses', label: 'Meses', min: 0, max: 99 }).meta,
  select: selectField({
    name: 'uso',
    label: 'Uso',
    options: [
      { value: 'residencial', label: 'Residencial' },
      { value: 'comercial', label: 'Comercial (não residencial)' },
    ],
  }).meta,
} satisfies Record<FieldMeta['kind'], FieldMeta>;

describe('formatFieldValue: um formato por tipo de campo', () => {
  it.each<[string, FieldMeta, unknown, string]>([
    [
      'texto como está',
      meta.text,
      'Ação “teste” — & <b>nº</b> 1º',
      'Ação “teste” — & <b>nº</b> 1º',
    ],
    ['textarea mantém a quebra de linha', meta.textarea, 'linha 1\nlinha 2', 'linha 1\nlinha 2'],
    ['CPF com máscara', meta.cpf, '52998224725', '529.982.247-25'],
    ['CNPJ numérico', meta.cnpj, '11222333000181', '11.222.333/0001-81'],
    ['CNPJ alfanumérico', meta.cnpj, '12ABC34501DE35', '12.ABC.345/01DE-35'],
    ['CPF no campo CPF ou CNPJ', meta.cpfOrCnpj, '52998224725', 'CPF 529.982.247-25'],
    [
      'CNPJ alfanumérico no CPF ou CNPJ',
      meta.cpfOrCnpj,
      '12ABC34501DE35',
      'CNPJ 12.ABC.345/01DE-35',
    ],
    ['CEP', meta.cep, '01310100', '01310-100'],
    ['dinheiro em reais', meta.money, 123_450, 'R$ 1.234,50'],
    ['um centavo', meta.money, 1, 'R$ 0,01'],
    ['data por extenso', meta.date, '2026-12-03', '3 de dezembro de 2026'],
    ['dia 1 é "1º"', meta.date, '2027-01-01', '1º de janeiro de 2027'],
    ['inteiro', meta.integer, 30, '30'],
    ['zero não é "não informado"', meta.integer, 0, '0'],
    ['opção pelo rótulo', meta.select, 'comercial', 'Comercial (não residencial)'],
  ])('%s', (_, field, value, expected) => {
    expect(formatFieldValue(field, value)).toBe(expected);
  });

  it.each([undefined, null, ''])('opcional vazio (%s) → "Não informado"', (value) => {
    const field = optional(cpfOrCnpjField({ name: 'doc', label: 'Doc' })).meta;
    expect(formatFieldValue(field, value)).toBe(NOT_INFORMED);
  });

  it.each<[string, FieldMeta, unknown]>([
    ['texto com número', meta.text, 42],
    ['dinheiro com texto', meta.money, '1.234,50'],
    ['CPF fora do formato', meta.cpf, '529.982.247-25'],
    ['opção desconhecida', meta.select, 'rural'],
    ['data inválida', meta.date, '2026-02-30'],
  ])('%s (dado que o schema não deixaria passar) → lança, sem citar o valor', (_, field, value) => {
    let error: unknown;
    try {
      formatFieldValue(field, value);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(String(value));
  });
});
