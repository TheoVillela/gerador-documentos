import { describe, expect, it } from 'vitest';
import {
  amountInWordsHint,
  centsToMoneyInput,
  formatMoneyOnBlur,
  sanitizeMoneyInput,
} from '../../../src/components/form/money';
import { parseBrlToCents } from '../../../src/domain/validation/br';
import { moneyField } from '../../../src/domain/validation/fields';

describe('sanitizeMoneyInput', () => {
  it.each([
    ['1.234,56', '1.234,56'],
    ['R$ 1.234,56', '1.234,56'],
    ['12a3', '123'],
    ['-10', '10'],
    ['1'.repeat(40), '1'.repeat(20)],
  ])('%j → %j', (input, expected) => {
    expect(sanitizeMoneyInput(input)).toBe(expected);
  });
});

describe('centsToMoneyInput', () => {
  it.each([
    [0, '0,00'],
    [5, '0,05'],
    [150_000, '1.500,00'],
    [123_456_789, '1.234.567,89'],
  ])('%i → %j', (cents, expected) => {
    expect(centsToMoneyInput(cents)).toBe(expected);
  });
});

describe('formatMoneyOnBlur', () => {
  it.each([
    ['1500', '1.500,00'],
    ['1500,5', '1.500,50'],
    ['1.500,50', '1.500,50'],
    ['0,99', '0,99'],
  ])('válido %j → %j', (input, expected) => {
    expect(formatMoneyOnBlur(input)).toBe(expected);
  });

  it.each(['1500.50', '1,2,3', '', ',5'])('inválido %j fica como está', (input) => {
    expect(formatMoneyOnBlur(input)).toBe(input);
  });
});

describe('dinheiro: formatos estranhos', () => {
  it.each([
    ['1e3', '13'],
    ['R$ 0,00', '0,00'],
    ['  ', ''],
    ['', ''],
    ['1 234,56', '1234,56'],
    ['１２３', ''],
  ])('sanitizeMoneyInput(%j) → %j', (input, expected) => {
    expect(sanitizeMoneyInput(input)).toBe(expected);
  });

  it.each([
    ['1.234,5', '1.234,50'],
    ['R$ 0,00', '0,00'],
    ['R$1.234,56', '1.234,56'],
    ['10.000.000,00', '10.000.000,00'],
    ['0', '0,00'],
    ['007', '7,00'],
  ])('formatMoneyOnBlur(%j) → %j', (input, expected) => {
    expect(formatMoneyOnBlur(input)).toBe(expected);
  });

  it.each(['1234.56', '1.2345,00', '1,234', '-5', '1e3', '   ', '9'.repeat(20), 'R$'])(
    'formatMoneyOnBlur(%j) deixa como está (não converte)',
    (input) => {
      expect(formatMoneyOnBlur(input)).toBe(input);
    },
  );

  it('centavos → texto → centavos volta ao mesmo valor (propriedade)', () => {
    for (const cents of [0, 1, 9, 10, 99, 100, 101, 999_999, 1_000_000_000, 123_456_789]) {
      expect(parseBrlToCents(centsToMoneyInput(cents))).toBe(cents);
    }
  });
});

describe('amountInWordsHint', () => {
  const meta = moneyField({ name: 'amount', label: 'Valor' }).meta;
  if (meta.kind !== 'money') throw new Error('expected money meta');
  const field = meta;

  it.each([
    ['9,90', 'Por extenso no documento: nove reais e noventa centavos'],
    ['0,01', 'Por extenso no documento: um centavo'],
    ['1.500', 'Por extenso no documento: mil e quinhentos reais'],
    ['R$ 2.500,50', 'Por extenso no documento: dois mil e quinhentos reais e cinquenta centavos'],
    ['1.000.000,00', 'Por extenso no documento: um milhão de reais'],
    ['10.000.000,00', 'Por extenso no documento: dez milhões de reais'],
  ])('%j → %j', (input, expected) => {
    expect(amountInWordsHint(field, input)).toBe(expected);
  });

  it.each([
    ['vazio', ''],
    ['só espaços', '   '],
    ['zero (abaixo do mínimo de 1 centavo)', '0,00'],
    ['mal formado', '1,2,3'],
    ['três casas decimais', '1,234'],
    ['acima do máximo do campo', '10.000.000,01'],
    ['enorme (colagem)', '9'.repeat(20)],
  ])('sem dica: %s', (_case, input) => {
    expect(amountInWordsHint(field, input)).toBeNull();
  });

  it('respeita os limites do próprio campo', () => {
    const narrow = moneyField({ name: 'x', label: 'X', minCents: 100, maxCents: 500 }).meta;
    if (narrow.kind !== 'money') throw new Error('expected money meta');

    expect(amountInWordsHint(narrow, '0,99')).toBeNull();
    expect(amountInWordsHint(narrow, '1,00')).toBe('Por extenso no documento: um real');
    expect(amountInWordsHint(narrow, '5,01')).toBeNull();
  });
});
