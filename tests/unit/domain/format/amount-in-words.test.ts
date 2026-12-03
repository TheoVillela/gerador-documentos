import { describe, expect, it } from 'vitest';
import { amountInWords } from '../../../../src/domain/format/amount-in-words';

const MAX_CENTS = 999_999_999_999_99;

describe('amountInWords: casos conhecidos', () => {
  it.each([
    // zero e centavos
    [0, 'zero reais'],
    [1, 'um centavo'],
    [2, 'dois centavos'],
    [10, 'dez centavos'],
    [50, 'cinquenta centavos'],
    [99, 'noventa e nove centavos'],
    // reais simples e dezenas difíceis
    [1_00, 'um real'],
    [1_01, 'um real e um centavo'],
    [2_00, 'dois reais'],
    [11_00, 'onze reais'],
    [14_00, 'catorze reais'],
    [16_00, 'dezesseis reais'],
    [17_00, 'dezessete reais'],
    [19_00, 'dezenove reais'],
    [20_00, 'vinte reais'],
    [21_00, 'vinte e um reais'],
    [99_99, 'noventa e nove reais e noventa e nove centavos'],
    // centenas: "cem" sozinho, "cento e ..."
    [100_00, 'cem reais'],
    [101_00, 'cento e um reais'],
    [110_00, 'cento e dez reais'],
    [150_00, 'cento e cinquenta reais'],
    [200_00, 'duzentos reais'],
    [999_00, 'novecentos e noventa e nove reais'],
    // milhares: "mil", nunca "um mil"
    [1000_00, 'mil reais'],
    [1001_00, 'mil e um reais'],
    [1100_00, 'mil e cem reais'],
    [1234_00, 'mil duzentos e trinta e quatro reais'],
    [2000_00, 'dois mil reais'],
    [2500_50, 'dois mil e quinhentos reais e cinquenta centavos'],
    [10_000_00, 'dez mil reais'],
    [21_000_00, 'vinte e um mil reais'],
    [100_000_00, 'cem mil reais'],
    [100_100_00, 'cem mil e cem reais'],
    [101_000_00, 'cento e um mil reais'],
    [
      999_999_99,
      'novecentos e noventa e nove mil novecentos e noventa e nove reais e noventa e nove centavos',
    ],
    // milhões: "de reais" quando o valor termina em milhão
    [1_000_000_00, 'um milhão de reais'],
    [1_000_000_01, 'um milhão de reais e um centavo'],
    [1_000_001_00, 'um milhão e um reais'],
    [1_000_100_00, 'um milhão e cem reais'],
    [1_001_000_00, 'um milhão e mil reais'],
    [1_100_000_00, 'um milhão e cem mil reais'],
    [1_200_000_00, 'um milhão e duzentos mil reais'],
    [1_230_000_00, 'um milhão, duzentos e trinta mil reais'],
    [1_001_500_00, 'um milhão, mil e quinhentos reais'],
    [1_230_500_00, 'um milhão, duzentos e trinta mil e quinhentos reais'],
    [2_000_000_00, 'dois milhões de reais'],
    [10_000_000_00, 'dez milhões de reais'],
    // bilhões
    [1_000_000_000_00, 'um bilhão de reais'],
    [2_000_000_000_00, 'dois bilhões de reais'],
    [1_000_000_001_00, 'um bilhão e um reais'],
    [1_500_000_000_00, 'um bilhão e quinhentos milhões de reais'],
  ])('%i centavos → "%s"', (cents, expected) => {
    expect(amountInWords(cents)).toBe(expected);
  });

  it('escreve o valor máximo aceito (R$ 999.999.999.999,99)', () => {
    expect(amountInWords(MAX_CENTS)).toBe(
      'novecentos e noventa e nove bilhões, novecentos e noventa e nove milhões, ' +
        'novecentos e noventa e nove mil novecentos e noventa e nove reais ' +
        'e noventa e nove centavos',
    );
  });
});

describe('amountInWords: entradas inválidas', () => {
  it.each([
    ['negativo', -1],
    ['fracionário', 1.5],
    ['NaN', Number.NaN],
    ['infinito', Number.POSITIVE_INFINITY],
    ['um centavo acima do máximo', MAX_CENTS + 1],
  ])('lança com centavos inválidos (%s)', (_, cents) => {
    expect(() => amountInWords(cents)).toThrow('amountInWords');
  });
});

/*
 * Teste de propriedade (sem biblioteca nova): para uma amostra grande e
 * determinística de valores, o texto (1) segue as regras de escrita e
 * (2) lido de volta por um parser independente dá o mesmo valor.
 */

const WORD_VALUES: Record<string, number> = {
  zero: 0,
  um: 1,
  dois: 2,
  três: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  catorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
  cem: 100,
  cento: 100,
  duzentos: 200,
  trezentos: 300,
  quatrocentos: 400,
  quinhentos: 500,
  seiscentos: 600,
  setecentos: 700,
  oitocentos: 800,
  novecentos: 900,
};
const SCALE_VALUES: Record<string, number> = {
  mil: 1e3,
  milhão: 1e6,
  milhões: 1e6,
  bilhão: 1e9,
  bilhões: 1e9,
};

/** Lê de volta "dois mil e quinhentos reais e cinquenta centavos" → 250050. */
function wordsToCents(text: string): number {
  let total = 0;
  let group = 0;
  let reais = 0;
  for (const token of text.split(/[\s,]+/)) {
    if (token === 'e' || token === 'de') continue;
    if (token in WORD_VALUES) {
      group += WORD_VALUES[token]!;
    } else if (token in SCALE_VALUES) {
      total += (group || 1) * SCALE_VALUES[token]!;
      group = 0;
    } else if (token === 'real' || token === 'reais') {
      reais = total + group;
      total = 0;
      group = 0;
    } else if (token === 'centavo' || token === 'centavos') {
      return reais * 100 + total + group;
    } else {
      throw new Error(`palavra desconhecida: ${token}`);
    }
  }
  return reais * 100;
}

/** Gerador pseudoaleatório com semente fixa: a amostra é sempre a mesma. */
function sample(): number[] {
  let seed = 20261203;
  const next = () => {
    seed = (seed * 48_271) % 2_147_483_647; // Park-Miller: o produto cabe no inteiro seguro
    return seed / 2_147_483_647;
  };
  const values: number[] = [];
  for (let c = 0; c <= 2_000; c++) values.push(c); // todos os centavos e reais baixos
  for (let r = 0; r <= 2_000; r++) values.push(r * 100); // reais redondos até 2.000
  for (let i = 0; i < 3_000; i++) {
    // espalha por todas as ordens de grandeza (1 a 14 dígitos)
    const digits = 1 + Math.floor(next() * 14);
    values.push(Math.floor(next() * 10 ** digits));
  }
  for (const scale of [1e3, 1e6, 1e9]) {
    // valores redondos em cada escala (onde mora o "e" e o "de")
    for (let k = 1; k <= 999; k += 7) values.push(k * scale * 100);
  }
  values.push(MAX_CENTS);
  return values.filter((v) => v <= MAX_CENTS);
}

describe('amountInWords: propriedades para uma amostra de valores', () => {
  const values = sample();

  it('lido de volta, o texto dá o mesmo valor', () => {
    const wrong = values.filter((v) => wordsToCents(amountInWords(v)) !== v);
    expect(wrong).toEqual([]);
  });

  it('nunca tem espaço duplo nem espaço nas pontas', () => {
    const wrong = values.filter((v) => {
      const text = amountInWords(v);
      return text.includes('  ') || text !== text.trim();
    });
    expect(wrong).toEqual([]);
  });

  it('nunca escreve "um mil" sozinho (só "mil"), mas aceita "vinte e um mil"', () => {
    const wrong = values.filter((v) => /(?<!\be )\bum mil\b/.test(amountInWords(v)));
    expect(wrong).toEqual([]);
  });

  it('nunca escreve "cento" sozinho (100 é "cem")', () => {
    const wrong = values.filter((v) => /\bcento(?! e )/.test(amountInWords(v)));
    expect(wrong).toEqual([]);
  });

  it('nunca tem "e" repetido, vírgula seguida de "e" ou "zero" fora do valor zero', () => {
    const wrong = values.filter((v) => {
      const text = amountInWords(v);
      return / e e /.test(text) || /, e /.test(text) || (v !== 0 && text.includes('zero'));
    });
    expect(wrong).toEqual([]);
  });

  it('sempre termina em real, reais, centavo ou centavos', () => {
    const wrong = values.filter((v) => !/ (real|reais|centavo|centavos)$/.test(amountInWords(v)));
    expect(wrong).toEqual([]);
  });

  it('usa o singular só para exatamente 1 real e 1 centavo', () => {
    const wrong = values.filter((v) => {
      const text = amountInWords(v);
      const reais = Math.floor(v / 100);
      const cents = v % 100;
      return /\breal\b/.test(text) !== (reais === 1) || /\bcentavo\b/.test(text) !== (cents === 1);
    });
    expect(wrong).toEqual([]);
  });
});
