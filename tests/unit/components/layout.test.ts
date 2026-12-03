import { describe, expect, it } from 'vitest';
import {
  fieldId,
  inputModeFor,
  isSegmented,
  placeholderFor,
} from '../../../src/components/form/layout';
import {
  cepField,
  cnpjField,
  cpfField,
  cpfOrCnpjField,
  moneyField,
  selectField,
  textField,
} from '../../../src/domain/validation/fields';

const select = (labels: string[]) => {
  const { meta } = selectField({
    name: 's',
    label: 'S',
    options: labels.map((label, i) => ({ value: `v${i}`, label })),
  });
  if (meta.kind !== 'select') throw new Error('unexpected');
  return meta;
};

describe('isSegmented', () => {
  it('até 3 opções curtas → botões', () => {
    expect(isSegmented(select(['Residencial', 'Comercial']))).toBe(true);
    expect(isSegmented(select(['Pix', 'Dinheiro', 'Cartão']))).toBe(true);
  });

  it('4 opções ou mais → <select>', () => {
    expect(isSegmented(select(['A', 'B', 'C', 'D']))).toBe(false);
  });

  it('rótulo longo → <select> (não cabe lado a lado no celular)', () => {
    expect(isSegmented(select(['Pix', 'Transferência bancária']))).toBe(false);
  });
});

describe('inputModeFor', () => {
  it('teclado numérico para CPF e CEP; decimal para dinheiro; texto para CNPJ (pode ter letra)', () => {
    expect(inputModeFor(cpfField({ name: 'a', label: 'A' }).meta)).toBe('numeric');
    expect(inputModeFor(cepField({ name: 'a', label: 'A' }).meta)).toBe('numeric');
    expect(inputModeFor(moneyField({ name: 'a', label: 'A' }).meta)).toBe('decimal');
    expect(inputModeFor(cnpjField({ name: 'a', label: 'A' }).meta)).toBe('text');
    expect(inputModeFor(cpfOrCnpjField({ name: 'a', label: 'A' }).meta)).toBe('text');
    expect(inputModeFor(textField({ name: 'a', label: 'A', maxLength: 5 }).meta)).toBe('text');
  });
});

describe('placeholderFor', () => {
  it('mostra só o formato (zeros), nunca um dado que pareça real', () => {
    expect(placeholderFor(cpfField({ name: 'a', label: 'A' }).meta)).toBe('000.000.000-00');
    expect(placeholderFor(cnpjField({ name: 'a', label: 'A' }).meta)).toBe('00.000.000/0000-00');
    expect(placeholderFor(cepField({ name: 'a', label: 'A' }).meta)).toBe('00000-000');
    expect(placeholderFor(textField({ name: 'a', label: 'A', maxLength: 5 }).meta)).toBeUndefined();
  });
});

describe('fieldId', () => {
  it('prefixa o nome do campo', () => {
    expect(fieldId('payerName')).toBe('campo-payerName');
  });
});
