import { describe, expect, it } from 'vitest';
import {
  formatBrl,
  formatCep,
  formatCnpj,
  formatCpf,
  formatCpfOrCnpj,
  formatDateLong,
} from '../../../../src/domain/format/br';

/*
 * CPFs e CNPJs fictícios: dígitos verificadores válidos, sem relação com pessoas
 * ou empresas reais. Os formatadores recebem o valor JÁ normalizado (saída do schema).
 */

describe('formatCpf', () => {
  it('formata 11 dígitos com pontos e traço', () => {
    expect(formatCpf('52998224725')).toBe('529.982.247-25');
  });

  it('preserva zeros à esquerda', () => {
    expect(formatCpf('01234567890')).toBe('012.345.678-90');
  });

  it.each([
    ['já mascarado', '529.982.247-25'],
    ['10 dígitos', '5299822472'],
    ['12 dígitos', '529982247250'],
    ['com letra', '5299822472A'],
    ['vazio', ''],
  ])('lança com entrada fora do formato (%s)', (_, value) => {
    expect(() => formatCpf(value)).toThrow('formatCpf');
  });
});

describe('formatCnpj', () => {
  it('formata o CNPJ numérico', () => {
    expect(formatCnpj('11222333000181')).toBe('11.222.333/0001-81');
  });

  it('formata o CNPJ alfanumérico', () => {
    expect(formatCnpj('12ABC34501DE35')).toBe('12.ABC.345/01DE-35');
  });

  it.each([
    ['já mascarado', '11.222.333/0001-81'],
    ['13 caracteres', '1122233300018'],
    ['15 caracteres', '112223330001811'],
    ['minúsculas (o schema devolve em maiúsculas)', '12abc34501de35'],
    ['letra no dígito verificador', '12ABC34501DE3A'],
    ['vazio', ''],
  ])('lança com entrada fora do formato (%s)', (_, value) => {
    expect(() => formatCnpj(value)).toThrow('formatCnpj');
  });
});

describe('formatCpfOrCnpj', () => {
  it('11 caracteres viram "CPF" com máscara', () => {
    expect(formatCpfOrCnpj('52998224725')).toBe('CPF 529.982.247-25');
  });

  it('14 caracteres viram "CNPJ" com máscara', () => {
    expect(formatCpfOrCnpj('11222333000181')).toBe('CNPJ 11.222.333/0001-81');
  });

  it('CNPJ alfanumérico vira "CNPJ" com máscara', () => {
    expect(formatCpfOrCnpj('12ABC34501DE35')).toBe('CNPJ 12.ABC.345/01DE-35');
  });

  it('lança com tamanho que não é CPF nem CNPJ', () => {
    expect(() => formatCpfOrCnpj('123456789012')).toThrow();
  });
});

describe('formatCep', () => {
  it('formata 8 dígitos com traço', () => {
    expect(formatCep('01310100')).toBe('01310-100');
  });

  it.each([
    ['já mascarado', '01310-100'],
    ['7 dígitos', '0131010'],
    ['9 dígitos', '013101000'],
    ['com letra', '0131010A'],
  ])('lança com entrada fora do formato (%s)', (_, value) => {
    expect(() => formatCep(value)).toThrow('formatCep');
  });
});

describe('formatBrl', () => {
  it.each([
    [0, 'R$ 0,00'],
    [1, 'R$ 0,01'],
    [10, 'R$ 0,10'],
    [99, 'R$ 0,99'],
    [100, 'R$ 1,00'],
    [15000, 'R$ 150,00'],
    [99999, 'R$ 999,99'],
    [100000, 'R$ 1.000,00'],
    [123456, 'R$ 1.234,56'],
    [100000000, 'R$ 1.000.000,00'],
    [1000000000, 'R$ 10.000.000,00'],
    [99999999999999, 'R$ 999.999.999.999,99'],
  ])('%i centavos → %s', (cents, expected) => {
    expect(formatBrl(cents)).toBe(expected);
  });

  it.each([
    ['negativo', -1],
    ['fracionário', 1.5],
    ['NaN', Number.NaN],
    ['infinito', Number.POSITIVE_INFINITY],
    ['acima do inteiro seguro', Number.MAX_SAFE_INTEGER + 1],
  ])('lança com centavos inválidos (%s)', (_, cents) => {
    expect(() => formatBrl(cents)).toThrow('formatBrl');
  });
});

describe('formatDateLong', () => {
  it('escreve a data por extenso, sem zero à esquerda no dia', () => {
    expect(formatDateLong('2026-12-03')).toBe('3 de dezembro de 2026');
  });

  it('dia 1 vira "1º" (uso formal)', () => {
    expect(formatDateLong('2026-03-01')).toBe('1º de março de 2026');
  });

  it('dias 10, 11 e 21 não ganham ordinal', () => {
    expect(formatDateLong('2026-05-10')).toBe('10 de maio de 2026');
    expect(formatDateLong('2026-05-11')).toBe('11 de maio de 2026');
    expect(formatDateLong('2026-05-21')).toBe('21 de maio de 2026');
  });

  it('escreve "março" com cedilha', () => {
    expect(formatDateLong('2026-03-15')).toContain('março');
  });

  it.each([
    ['01', 'janeiro'],
    ['02', 'fevereiro'],
    ['03', 'março'],
    ['04', 'abril'],
    ['05', 'maio'],
    ['06', 'junho'],
    ['07', 'julho'],
    ['08', 'agosto'],
    ['09', 'setembro'],
    ['10', 'outubro'],
    ['11', 'novembro'],
    ['12', 'dezembro'],
  ])('mês %s → %s', (month, name) => {
    expect(formatDateLong(`2026-${month}-15`)).toBe(`15 de ${name} de 2026`);
  });

  it.each([
    ['mês 00', '2026-00-10'],
    ['mês 13', '2026-13-10'],
    ['formato brasileiro', '03/12/2026'],
    ['sem zero à esquerda', '2026-1-5'],
    ['com hora', '2026-12-03T00:00:00Z'],
    ['vazio', ''],
  ])('lança com entrada fora do formato (%s)', (_, value) => {
    expect(() => formatDateLong(value)).toThrow('formatDateLong');
  });
});
