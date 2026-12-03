import { describe, expect, it } from 'vitest';
import {
  firstDisallowedChar,
  formatIsoDateBr,
  hasOnlyAllowedChars,
  isValidCnpj,
  isValidCpf,
  isValidIsoDate,
  normalizeCep,
  normalizeCnpj,
  normalizeCpf,
  normalizeText,
  parseBrlToCents,
  parseCnpj,
  parseCpf,
} from '../../../../src/domain/validation/br';

/*
 * Todos os CPFs e CNPJs abaixo são fictícios: dígitos verificadores calculados
 * para o teste, sem relação com pessoas ou empresas reais.
 */

describe('CPF', () => {
  describe('normalizeCpf', () => {
    it('remove a máscara e devolve só os 11 dígitos', () => {
      expect(normalizeCpf('529.982.247-25')).toBe('52998224725');
    });

    it('aceita o CPF já sem máscara', () => {
      expect(normalizeCpf('52998224725')).toBe('52998224725');
    });

    it.each(['5299822472', '529982247255', ''])('recusa tamanho diferente de 11 (%j)', (cpf) => {
      expect(normalizeCpf(cpf)).toBeNull();
    });

    it.each(['529.982.247/25', '529_982_247_25', '529.982.247-2A', '５２９９８２２４７２５'])(
      'recusa caracteres fora de dígito, ponto, hífen e espaço (%j)',
      (cpf) => {
        expect(normalizeCpf(cpf)).toBeNull();
      },
    );
  });

  describe('isValidCpf', () => {
    it.each([
      '529.982.247-25',
      '52998224725',
      '111.444.777-35',
      '123.456.789-09',
      '987.654.321-00',
    ])('aceita CPF com dígitos verificadores corretos (%s)', (cpf) => {
      expect(isValidCpf(cpf)).toBe(true);
    });

    it('recusa CPF com o primeiro dígito verificador errado', () => {
      expect(isValidCpf('529.982.247-35')).toBe(false);
    });

    it('recusa CPF com o segundo dígito verificador errado', () => {
      expect(isValidCpf('529.982.247-24')).toBe(false);
    });

    it('recusa CPF com um dígito da base trocado (DV deixa de bater)', () => {
      expect(isValidCpf('529.982.248-25')).toBe(false);
    });

    it.each(['00000000000', '11111111111', '999.999.999-99'])(
      'recusa CPF com todos os dígitos iguais (%s), mesmo que o DV "bata"',
      (cpf) => {
        expect(isValidCpf(cpf)).toBe(false);
      },
    );

    it.each(['5299822472', '529982247250', '', 'abc.def.ghi-jk', '529.982.247-2X'])(
      'recusa tamanho errado ou letras (%j)',
      (cpf) => {
        expect(isValidCpf(cpf)).toBe(false);
      },
    );

    it('recusa máscara com separador estranho (barra)', () => {
      expect(isValidCpf('529/982/247-25')).toBe(false);
    });

    it('aceita espaços e máscara fora do lugar, desde que só haja dígitos, ponto, hífen e espaço', () => {
      // Comportamento atual (tolerante): a máscara é descartada, só os dígitos contam.
      expect(isValidCpf('529 982 247 25')).toBe(true);
      expect(isValidCpf('52.998.2247-25')).toBe(true);
    });
  });
});

describe('CNPJ', () => {
  describe('normalizeCnpj', () => {
    it('remove a máscara do CNPJ numérico', () => {
      expect(normalizeCnpj('11.222.333/0001-81')).toBe('11222333000181');
    });

    it('remove a máscara do CNPJ alfanumérico', () => {
      expect(normalizeCnpj('12.ABC.345/01DE-35')).toBe('12ABC34501DE35');
    });

    it('converte letras minúsculas para maiúsculas', () => {
      expect(normalizeCnpj('12.abc.345/01de-35')).toBe('12ABC34501DE35');
    });

    it('recusa letra na posição dos dígitos verificadores', () => {
      expect(normalizeCnpj('12.ABC.345/01DE-3A')).toBeNull();
    });

    it.each(['1122233300018', '112223330001811', ''])(
      'recusa tamanho diferente de 14 (%j)',
      (v) => {
        expect(normalizeCnpj(v)).toBeNull();
      },
    );

    it.each([
      '11.222.333/0001_81',
      '12.ÁBC.345/01DE-35',
      '11,222,333/0001-81',
      '11.222.333|0001-81',
    ])('recusa caracteres fora de [0-9A-Z] e da máscara (%j)', (v) => {
      expect(normalizeCnpj(v)).toBeNull();
    });
  });

  describe('isValidCnpj', () => {
    it('aceita CNPJ numérico válido com máscara', () => {
      expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    });

    it('aceita CNPJ numérico válido sem máscara', () => {
      expect(isValidCnpj('11222333000181')).toBe(true);
    });

    it('aceita o exemplo alfanumérico oficial da Receita (12.ABC.345/01DE-35)', () => {
      expect(isValidCnpj('12.ABC.345/01DE-35')).toBe(true);
    });

    it('aceita CNPJ alfanumérico calculado à mão (AB.1CD.2EF/0001-70)', () => {
      /*
       * Valor = ASCII − 48: A=17 B=18 1=1 C=19 D=20 2=2 E=21 F=22 0 0 0 1
       * DV1, pesos 5 4 3 2 9 8 7 6 5 4 3 2:
       *   85+72+3+38+180+16+147+132+0+0+0+2 = 675; 675 % 11 = 4 → 11−4 = 7
       * DV2, pesos 6 5 4 3 2 9 8 7 6 5 4 3 2 (inclui o DV1 = 7):
       *   102+90+4+57+40+18+168+154+0+0+0+3+14 = 650; 650 % 11 = 1 → resto < 2 → 0
       */
      expect(isValidCnpj('AB.1CD.2EF/0001-70')).toBe(true);
    });

    it('aceita CNPJ alfanumérico em minúsculas', () => {
      expect(isValidCnpj('ab.1cd.2ef/0001-70')).toBe(true);
    });

    it('recusa CNPJ numérico com o primeiro DV errado', () => {
      expect(isValidCnpj('11.222.333/0001-91')).toBe(false);
    });

    it('recusa CNPJ numérico com o segundo DV errado', () => {
      expect(isValidCnpj('11.222.333/0001-80')).toBe(false);
    });

    it('recusa CNPJ alfanumérico com DV errado', () => {
      expect(isValidCnpj('12.ABC.345/01DE-36')).toBe(false);
    });

    it('recusa CNPJ alfanumérico com uma letra da base trocada', () => {
      expect(isValidCnpj('12.ABD.345/01DE-35')).toBe(false);
    });

    it('recusa CNPJ com letra no DV', () => {
      expect(isValidCnpj('12.ABC.345/01DE-3E')).toBe(false);
    });

    it.each(['00000000000000', '11.111.111/1111-11'])(
      'recusa CNPJ com todos os caracteres iguais (%s)',
      (v) => {
        expect(isValidCnpj(v)).toBe(false);
      },
    );

    it.each(['1122233300018', '112223330001810', '', '11.222.333/0001-8@'])(
      'recusa tamanho errado ou caractere fora do permitido (%j)',
      (v) => {
        expect(isValidCnpj(v)).toBe(false);
      },
    );
  });
});

describe('normalizeCep', () => {
  it('remove o hífen do CEP', () => {
    expect(normalizeCep('01310-100')).toBe('01310100');
  });

  it('aceita CEP sem máscara', () => {
    expect(normalizeCep('01310100')).toBe('01310100');
  });

  it.each(['0131010', '013101000', '', '01310-10A', '01310/100'])(
    'recusa tamanho errado ou caractere inválido (%j)',
    (v) => {
      expect(normalizeCep(v)).toBeNull();
    },
  );
});

describe('parseBrlToCents', () => {
  it.each([
    ['1.234,56', 123456],
    ['R$ 1.234,56', 123456],
    ['R$1.234,56', 123456],
    ['1234,5', 123450],
    ['0,01', 1],
    ['1234', 123400],
    ['1.000.000,00', 100000000],
    ['  12,30  ', 1230],
  ])('converte %j em %i centavos', (input, cents) => {
    expect(parseBrlToCents(input)).toBe(cents);
  });

  it('aceita o valor formatado pelo próprio toLocaleString (espaço não separável após R$)', () => {
    const formatted = (1234.56).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    expect(parseBrlToCents(formatted)).toBe(123456);
  });

  it.each(['1,234.56', '12,345', '-1', '1.23,00', 'abc', '', '1,', ',50', '1.2345', 'R$', '1 234'])(
    'recusa valor mal formado (%j)',
    (input) => {
      expect(parseBrlToCents(input)).toBeNull();
    },
  );

  it('recusa valor grande demais para um inteiro seguro', () => {
    expect(parseBrlToCents('99999999999999999999')).toBeNull();
  });
});

describe('isValidIsoDate', () => {
  it('aceita uma data comum', () => {
    expect(isValidIsoDate('2026-12-02')).toBe(true);
  });

  it('aceita 29 de fevereiro em ano bissexto (2028)', () => {
    expect(isValidIsoDate('2028-02-29')).toBe(true);
  });

  it('recusa 29 de fevereiro em ano não bissexto (2026)', () => {
    expect(isValidIsoDate('2026-02-29')).toBe(false);
  });

  it.each(['2026-13-01', '2026-00-10', '2026-04-31', '2026-01-00', '2026-01-32'])(
    'recusa mês ou dia impossível (%s)',
    (v) => {
      expect(isValidIsoDate(v)).toBe(false);
    },
  );

  it.each([
    '02/12/2026',
    '2026-1-01',
    '2026/12/02',
    '20261202',
    '2026-12-02T00:00:00Z',
    '',
    ' 2026-12-02',
  ])('recusa formato diferente de AAAA-MM-DD (%j)', (v) => {
    expect(isValidIsoDate(v)).toBe(false);
  });
});

describe('parseCpf', () => {
  it('devolve só os dígitos quando o CPF é válido', () => {
    expect(parseCpf('529.982.247-25')).toBe('52998224725');
  });

  it('devolve null quando o DV está errado', () => {
    expect(parseCpf('529.982.247-26')).toBeNull();
  });

  it('devolve null para CPF com todos os dígitos iguais', () => {
    expect(parseCpf('111.111.111-11')).toBeNull();
  });
});

describe('parseCnpj', () => {
  it('devolve o CNPJ sem máscara e em maiúsculas quando é válido', () => {
    expect(parseCnpj('ab.1cd.2ef/0001-70')).toBe('AB1CD2EF000170');
  });

  it('devolve null quando o DV está errado', () => {
    expect(parseCnpj('11.222.333/0001-82')).toBeNull();
  });
});

describe('formatIsoDateBr', () => {
  it('converte AAAA-MM-DD em DD/MM/AAAA', () => {
    expect(formatIsoDateBr('2026-01-31')).toBe('31/01/2026');
  });

  it('não sofre efeito de fuso horário no primeiro dia do ano', () => {
    expect(formatIsoDateBr('2026-01-01')).toBe('01/01/2026');
  });
});

describe('normalizeText', () => {
  it('remove espaços nas pontas', () => {
    expect(normalizeText('  Maria Fictícia  ')).toBe('Maria Fictícia');
  });

  it('compõe letra + acento combinante em um único caractere (NFC)', () => {
    const result = normalizeText('Jose\u0301');
    expect(result).toBe('José');
    expect(result).toHaveLength(4);
  });

  it('troca \\r\\n e \\r soltos por \\n', () => {
    expect(normalizeText('linha 1\r\nlinha 2\rlinha 3')).toBe('linha 1\nlinha 2\nlinha 3');
  });

  it('troca tabulação por espaço', () => {
    expect(normalizeText('Rua\tFictícia')).toBe('Rua Fictícia');
  });

  it.each([
    ['hífen suave (U+00AD)', '\u00AD'],
    ['espaço de largura zero (U+200B)', '\u200B'],
    ['ZWNJ (U+200C)', '\u200C'],
    ['ZWJ (U+200D)', '\u200D'],
    ['BOM (U+FEFF)', '\uFEFF'],
  ])('remove %s', (_, invisible) => {
    expect(normalizeText(`Ma${invisible}ria`)).toBe('Maria');
  });

  it('junta 3 ou mais quebras de linha seguidas em 2', () => {
    expect(normalizeText('a\n\n\nb\n\n\n\n\nc')).toBe('a\n\nb\n\nc');
  });

  it('mantém 2 quebras de linha seguidas (parágrafo)', () => {
    expect(normalizeText('a\n\nb')).toBe('a\n\nb');
  });

  it('junta quebras \\r\\n repetidas depois de normalizar', () => {
    expect(normalizeText('a\r\n\r\n\r\nb')).toBe('a\n\nb');
  });
});

describe('normalizeText: texto colado do Word ou do celular', () => {
  it('troca espaço não separável (NBSP e o estreito) por espaço comum', () => {
    expect(normalizeText('R$\u00A0100\u202Fmil')).toBe('R$ 100 mil');
  });

  it('troca reticências tipográficas por três pontos', () => {
    expect(normalizeText('e assim por diante…')).toBe('e assim por diante...');
  });

  it('o resultado normalizado passa na checagem de caracteres', () => {
    expect(hasOnlyAllowedChars(normalizeText('Aluguel\tde\u00A0março\u200B…'), false)).toBe(true);
  });
});

describe('hasOnlyAllowedChars', () => {
  it('aceita letras acentuadas, cedilha, dígitos e pontuação comum', () => {
    const text = `Ação nº 12: São João, R$ 1.234,56 (50%) — "ok" 'sim' º ª ° § @ # * + = _ / \\ & ; ! ?`;
    expect(hasOnlyAllowedChars(text, false)).toBe(true);
  });

  it('aceita aspas tipográficas, travessões e marcador (•)', () => {
    expect(hasOnlyAllowedChars('“Fulano” ‘de Tal’ – teste — fim • item', false)).toBe(true);
  });

  it('aceita as letras do Latin Extended-A que a fonte WinAnsi desenha (Œ œ Š š Ÿ Ž ž)', () => {
    expect(hasOnlyAllowedChars('Œuvre œil Šimon šal Ÿves Žana žito', false)).toBe(true);
  });

  it('aceita os limites da faixa Latin-1 (À, Ö, Ø, ö, ø, ÿ)', () => {
    expect(hasOnlyAllowedChars('ÀÖØöøÿ', false)).toBe(true);
  });

  it.each([
    ['Ł (U+0141)', 0x141],
    ['ő (U+0151)', 0x151],
    ['ş (U+015F)', 0x15f],
    ['ą (U+0105)', 0x105],
    ['č (U+010D)', 0x10d],
    ['Ā (U+0100, início da faixa Extended-A)', 0x100],
    ['ſ (U+017F, fim da faixa Extended-A)', 0x17f],
  ])('recusa %s, do Latin Extended-A, que a fonte WinAnsi não desenha', (_, codePoint) => {
    expect(hasOnlyAllowedChars(`Nome ${String.fromCodePoint(codePoint)}`, false)).toBe(false);
  });

  it('aceita texto vazio', () => {
    expect(hasOnlyAllowedChars('', false)).toBe(true);
  });

  it('recusa quebra de linha em campo de uma linha', () => {
    expect(hasOnlyAllowedChars('linha 1\nlinha 2', false)).toBe(false);
  });

  it('aceita quebra de linha em campo de várias linhas', () => {
    expect(hasOnlyAllowedChars('linha 1\nlinha 2', true)).toBe(true);
  });

  it.each([
    ['emoji', 'Recibo \u{1F600}'],
    ['alfabeto cirílico', 'Иван'],
    ['alfabeto grego', 'αβγ'],
    ['ideogramas', '東京'],
    ['árabe', 'مرحبا'],
    ['letras de largura total', 'ＡＢＣ'],
    ['ligadura fi', 'ﬁm'],
    ['IPA', 'ʃ'],
    ['versalete', 'ᴀ'],
    ['vietnamita (ạ)', 'ạ'],
    ['numeral romano', 'Ⅻ'],
    ['sobrescrito ²', 'm²'],
    ['sobrescrito ⁿ', 'ⁿ'],
    ['sinal de vezes', '2×3'],
    ['sinal de divisão', '6÷2'],
    ['reticências tipográficas (sem normalizar)', 'fim…'],
    ['NBSP (sem normalizar)', 'R$\u00A01'],
    ['espaço de largura zero (sem normalizar)', 'Ma\u200Bria'],
    ['caractere nulo', 'Ma\u0000ria'],
    ['tabulação (sem normalizar)', 'Ma\tria'],
    ['inversão bidirecional', 'Ma\u202Eria'],
    ['marca combinante solta', 'q\u0301'],
    ['texto zalgo', 'a\u0300\u0301\u0302\u0303'],
    ['\\r solto', 'linha\rlinha'],
    ['sinais de < e >', '<script>alert(1)</script>'],
  ])('recusa %s', (_, text) => {
    expect(hasOnlyAllowedChars(text, true)).toBe(false);
  });
});

describe('firstDisallowedChar', () => {
  it('devolve null quando todo o texto é permitido', () => {
    expect(firstDisallowedChar('Recibo nº 1', false)).toBeNull();
  });

  it('devolve o primeiro caractere proibido', () => {
    expect(firstDisallowedChar('ok Ж depois \u{1F600}', false)).toBe('Ж');
  });

  it('devolve o emoji inteiro (par substituto), não meio caractere', () => {
    expect(firstDisallowedChar('a\u{1F600}', false)).toBe('\u{1F600}');
  });

  it('devolve \\n em campo de uma linha', () => {
    expect(firstDisallowedChar('a\nb', false)).toBe('\n');
  });

  it('ignora \\n em campo de várias linhas', () => {
    expect(firstDisallowedChar('a\nb', true)).toBeNull();
  });
});
