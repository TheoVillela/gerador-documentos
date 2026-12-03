import { describe, expect, it } from 'vitest';
import { applyMask, maskCpfOrCnpj, maskFor } from '../../../src/components/form/mask';
import { cepField, cnpjField, cpfField, textField } from '../../../src/domain/validation/fields';

describe('applyMask', () => {
  const CPF = '000.000.000-00';

  it.each([
    ['', ''],
    ['5', '5'],
    ['529', '529'],
    ['5299', '529.9'],
    ['52998224725', '529.982.247-25'],
    ['529.982.247-25', '529.982.247-25'],
    ['529 982 247 25', '529.982.247-25'],
    ['5299822472599999', '529.982.247-25'],
  ])('CPF %j → %j', (input, expected) => {
    expect(applyMask(input, CPF)).toBe(expected);
  });

  it('descarta letra em posição de dígito', () => {
    expect(applyMask('52a9b98', CPF)).toBe('529.98');
  });

  it('não deixa literal pendurado no fim (apagar funciona)', () => {
    expect(applyMask('529.', CPF)).toBe('529');
    expect(applyMask('529.982.', CPF)).toBe('529.982');
  });

  it('CEP', () => {
    expect(applyMask('01310100', '00000-000')).toBe('01310-100');
    expect(applyMask('01310', '00000-000')).toBe('01310');
  });

  it('CNPJ alfanumérico: letra vira maiúscula nas posições A; dígito verificador só número', () => {
    const CNPJ = 'AA.AAA.AAA/AAAA-00';
    expect(applyMask('12abc34501de35', CNPJ)).toBe('12.ABC.345/01DE-35');
    expect(applyMask('11222333000181', CNPJ)).toBe('11.222.333/0001-81');
    // Letra nas posições finais (só dígito) é descartada.
    expect(applyMask('12ABC34501DEXY', CNPJ)).toBe('12.ABC.345/01DE');
  });

  it('ignora caracteres fora de [0-9A-Za-z] (acentos, emoji, pontuação)', () => {
    expect(applyMask('5é2💥9', CPF)).toBe('529');
  });
});

describe('maskCpfOrCnpj', () => {
  it.each([
    ['529982247', '529.982.247'],
    ['52998224725', '529.982.247-25'],
    // 12º dígito: vira CNPJ.
    ['112223330001', '11.222.333/0001'],
    ['11222333000181', '11.222.333/0001-81'],
    // Letra: CNPJ alfanumérico desde o início.
    ['12A', '12.A'],
    ['12abc34501de35', '12.ABC.345/01DE-35'],
  ])('%j → %j', (input, expected) => {
    expect(maskCpfOrCnpj(input)).toBe(expected);
  });

  it.each([
    ['CPF: 529.982.247-25', '529.982.247-25'],
    ['cpf 52998224725', '529.982.247-25'],
    ['CPF-529.982.247-25', '529.982.247-25'],
    ['  Cnpj: 11.222.333/0001-81', '11.222.333/0001-81'],
    ['CNPJ 12.ABC.345/01DE-35', '12.ABC.345/01DE-35'],
  ])('tira o rótulo colado %j → %j', (input, expected) => {
    expect(maskCpfOrCnpj(input)).toBe(expected);
  });

  it('não confunde CNPJ alfanumérico que só começa parecido com rótulo sem separador', () => {
    // "CP" sozinho não é rótulo: segue como CNPJ alfanumérico.
    expect(maskCpfOrCnpj('CP1234567890')).toBe('CP.123.456/7890');
  });

  it('volta para CPF ao apagar até 11 dígitos', () => {
    expect(maskCpfOrCnpj('11.222.333/000')).toBe('112.223.330-00');
  });
});

describe('maskFor', () => {
  it('usa a máscara dos metadados para CPF, CNPJ e CEP', () => {
    expect(maskFor(cpfField({ name: 'a', label: 'A' }).meta)?.('52998224725')).toBe(
      '529.982.247-25',
    );
    expect(maskFor(cnpjField({ name: 'a', label: 'A' }).meta)?.('11222333000181')).toBe(
      '11.222.333/0001-81',
    );
    expect(maskFor(cepField({ name: 'a', label: 'A' }).meta)?.('01310100')).toBe('01310-100');
  });

  it('texto livre não tem máscara', () => {
    expect(maskFor(textField({ name: 'a', label: 'A', maxLength: 10 }).meta)).toBeNull();
  });
});

describe('máscaras: colagem com lixo e entradas longas', () => {
  const CPF = '000.000.000-00';
  const CNPJ = 'AA.AAA.AAA/AAAA-00';
  const CEP = '00000-000';

  it.each([
    ['rótulo antes', 'CPF: 529.982.247-25', '529.982.247-25'],
    ['tabulação e quebra de linha', '\t529.982.247-25\n', '529.982.247-25'],
    ['espaço não separável', '529 982 247 25', '529.982.247-25'],
    ['dígitos de largura total (não são [0-9])', '５２９', ''],
    ['só lixo', '---...///', ''],
  ])('CPF: %s', (_, input, expected) => {
    expect(applyMask(input, CPF)).toBe(expected);
  });

  it('CEP colado com "CEP" e traço longo', () => {
    expect(applyMask('CEP 01310—100', CEP)).toBe('01310-100');
  });

  it('CNPJ alfanumérico: letra minúscula com acento é descartada, não convertida', () => {
    // "é" vira "É" no toUpperCase, que não é [A-Z]: some.
    expect(applyMask('12ébc34501de35', CNPJ)).toBe('12.BC3.450/1DE3-5');
  });

  it.each([1_000, 100_000, 1_000_000])(
    'colagem de %i caracteres: saída nunca passa do tamanho da máscara',
    (size) => {
      expect(applyMask('9'.repeat(size), CPF)).toHaveLength(CPF.length);
      expect(applyMask('Z'.repeat(size), CNPJ)).toBe('ZZ.ZZZ.ZZZ/ZZZZ');
      expect(maskCpfOrCnpj('x'.repeat(size))).toBe('XX.XXX.XXX/XXXX');
    },
  );

  it('pior caso: 1 milhão de letras num campo só de dígitos termina rápido e vazio', () => {
    const inicio = performance.now();

    const out = applyMask('a'.repeat(1_000_000), CPF);

    expect(out).toBe('');
    expect(performance.now() - inicio).toBeLessThan(1000);
  });

  it('aplicar a máscara duas vezes dá o mesmo resultado (propriedade: idempotente)', () => {
    const entradas = ['52998224725', '529.982', '12abc34501de35', 'CPF 1', '', '9'.repeat(30)];
    for (const mask of [CPF, CNPJ, CEP]) {
      for (const input of entradas) {
        const once = applyMask(input, mask);
        expect(applyMask(once, mask)).toBe(once);
      }
    }
    for (const input of entradas) {
      const once = maskCpfOrCnpj(input);
      expect(maskCpfOrCnpj(once)).toBe(once);
    }
  });
});

describe('maskCpfOrCnpj: colagem de CPF com texto em volta', () => {
  // Rótulo no COMEÇO ("CPF:", "CNPJ -") é tirado antes de escolher a máscara.
  // Texto DEPOIS do número continua virando CNPJ alfanumérico: o schema recusa
  // ("CPF ou CNPJ inválido."), nada inválido passa; a pessoa precisa apagar o resto.
  it.each([
    ['CPF: 111.444.777-35', '111.444.777-35'],
    ['111.444.777-35 (Ana)', '11.144.477/735A'],
  ])('%j → %j', (input, expected) => {
    expect(maskCpfOrCnpj(input)).toBe(expected);
  });
});
