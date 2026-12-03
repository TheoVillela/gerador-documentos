import { describe, expect, it } from 'vitest';
import {
  centsToMoneyInput,
  formatMoneyOnBlur,
  sanitizeMoneyInput,
} from '../../../src/components/form/money';
import { parseBrlToCents } from '../../../src/domain/validation/br';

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
