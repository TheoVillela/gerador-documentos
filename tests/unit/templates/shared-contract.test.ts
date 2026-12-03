import { describe, expect, it } from 'vitest';
import { qualification } from '../../../src/templates/shared/contract';

describe('qualification: pessoa física pelo CPF, pessoa jurídica pelo CNPJ', () => {
  it('CPF com endereço: "residente e domiciliado(a) em"', () => {
    expect(qualification('Fulano', '52998224725', 'Rua X, 1.')).toBe(
      'Fulano, inscrito(a) no CPF sob o nº 529.982.247-25, residente e domiciliado(a) em Rua X, 1.',
    );
  });

  it('CNPJ numérico com endereço: "pessoa jurídica ... com sede em"', () => {
    expect(qualification('Exemplo Ltda.', '11222333000181', 'Rua X, 1')).toBe(
      'Exemplo Ltda., pessoa jurídica inscrita no CNPJ sob o nº 11.222.333/0001-81, com sede em Rua X, 1.',
    );
  });

  it('CNPJ alfanumérico sem endereço', () => {
    expect(qualification('Exemplo S.A.', '12ABC34501DE35')).toBe(
      'Exemplo S.A., pessoa jurídica inscrita no CNPJ sob o nº 12.ABC.345/01DE-35.',
    );
  });

  it('CPF sem endereço termina logo depois do número', () => {
    expect(qualification('Fulano', '52998224725')).toBe(
      'Fulano, inscrito(a) no CPF sob o nº 529.982.247-25.',
    );
  });

  it.each([
    ['Fulano,', 'Fulano'],
    ['Fulano ;', 'Fulano'],
    ['Fulano:', 'Fulano'],
  ])('nome terminado em %j não duplica a pontuação', (name, clean) => {
    expect(qualification(name, '52998224725')).toBe(
      `${clean}, inscrito(a) no CPF sob o nº 529.982.247-25.`,
    );
  });
});
