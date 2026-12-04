import { describe, expect, it } from 'vitest';
import { MAX_EMAIL_LENGTH, parseEmail } from '../../../../src/domain/validation/email';

describe('parseEmail', () => {
  it('aceita e-mail comum', () => {
    expect(parseEmail('zzq.ficticio@example.com')).toBe('zzq.ficticio@example.com');
  });

  it('tira espaços das pontas', () => {
    expect(parseEmail('  zzq@example.com \n')).toBe('zzq@example.com');
  });

  it('domínio em minúsculas, parte local como veio', () => {
    expect(parseEmail('Zzq.Ficticio@Example.COM')).toBe('Zzq.Ficticio@example.com');
  });

  it(`aceita exatamente ${MAX_EMAIL_LENGTH} caracteres`, () => {
    const local = 'a'.repeat(64);
    const domain = `${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(MAX_EMAIL_LENGTH - 64 - 1 - 63 - 1 - 63 - 1 - 4)}.com`;
    const email = `${local}@${domain}`;
    expect(email).toHaveLength(MAX_EMAIL_LENGTH);
    expect(parseEmail(email)).toBe(email);
  });

  it(`recusa ${MAX_EMAIL_LENGTH + 1} caracteres`, () => {
    const email = `${'a'.repeat(64)}@${'b'.repeat(MAX_EMAIL_LENGTH - 64 - 1 - 4 + 1)}.com`;
    expect(email).toHaveLength(MAX_EMAIL_LENGTH + 1);
    expect(parseEmail(email)).toBeNull();
  });

  it.each([
    '',
    '   ',
    'sem-arroba',
    '@example.com',
    'zzq@',
    'zzq@@example.com',
    'zzq @example.com',
    'zzq@example',
    'zzq@exa mple.com',
    '<script>@example.com',
    'zzq@example.com\r\nBcc: outro@example.com',
  ])('recusa %j', (valor) => {
    expect(parseEmail(valor)).toBeNull();
  });

  it.each([null, undefined, 123, {}, ['zzq@example.com']])('recusa tipo errado (%j)', (valor) => {
    expect(parseEmail(valor)).toBeNull();
  });
});

/** E-mail com `length` caracteres, rótulos de domínio de no máximo 63 (só o tamanho decide). */
function emailComTamanho(length: number): string {
  const local = 'a'.repeat(64);
  const sufixo = '.com';
  let resto = length - local.length - 1 - sufixo.length;
  const rotulos: string[] = [];
  while (resto > 0) {
    const tamanho = Math.min(63, resto);
    // Rótulo seguido de ponto ocupa tamanho + 1; o último não tem ponto.
    if (resto - tamanho === 1) {
      rotulos.push('b'.repeat(tamanho - 1));
      resto -= tamanho;
    } else {
      rotulos.push('b'.repeat(tamanho));
      resto -= tamanho + 1;
    }
  }
  return `${local}@${rotulos.join('.')}${sufixo}`;
}

describe('parseEmail: limites de tamanho', () => {
  it('254 caracteres com rótulos válidos é aceito', () => {
    const email = emailComTamanho(254);
    expect(email).toHaveLength(254);
    expect(parseEmail(email)).toBe(email);
  });

  it('255 caracteres com rótulos válidos é recusado só pelo tamanho', () => {
    const email = emailComTamanho(255);
    expect(email).toHaveLength(255);
    expect(
      email
        .split('@')[1]
        .split('.')
        .every((r) => r.length <= 63),
    ).toBe(true);
    expect(parseEmail(email)).toBeNull();
  });

  it('254 caracteres com espaços em volta é aceito (o tamanho conta depois do trim)', () => {
    const email = emailComTamanho(254);
    expect(parseEmail(`   ${email}\t`)).toBe(email);
  });

  it('texto gigante (1 MB) é recusado rápido', () => {
    const inicio = performance.now();
    expect(parseEmail(`${'a'.repeat(1024 * 1024)}@example.com`)).toBeNull();
    expect(performance.now() - inicio).toBeLessThan(1000);
  });

  it('entrada feita para retrocesso de regex (muitos pontos e hífens) responde rápido', () => {
    const inicio = performance.now();
    expect(parseEmail(`${'a.'.repeat(100)}@${'b-'.repeat(60)}`)).toBeNull();
    expect(performance.now() - inicio).toBeLessThan(1000);
  });
});

describe('parseEmail: espaços e maiúsculas', () => {
  it.each([
    ['tab e quebra de linha nas pontas', '\tzzq@example.com\n'],
    ['espaço sem quebra (NBSP) nas pontas', '\u00A0zzq@example.com\u00A0'],
    ['BOM no início', '\uFEFFzzq@example.com'],
  ])('%s: tira e aceita', (_caso, valor) => {
    expect(parseEmail(valor)).toBe('zzq@example.com');
  });

  it('tudo em maiúsculas: domínio vira minúsculas, parte local fica', () => {
    expect(parseEmail('ZZQ.FICTICIO@EXAMPLE.COM')).toBe('ZZQ.FICTICIO@example.com');
  });

  it('normalizar duas vezes dá o mesmo resultado (idempotente)', () => {
    for (const valor of [' Zzq@Example.COM ', 'zzq+tag@Sub.Example.co.uk']) {
      const uma = parseEmail(valor);
      expect(parseEmail(uma)).toBe(uma);
    }
  });
});

describe('parseEmail: caracteres de controle e invisíveis', () => {
  it.each([
    ['NUL no fim', 'zzq@example.com\u0000'],
    ['NUL no domínio', 'zzq@ex\u0000ample.com'],
    ['espaço de largura zero na parte local', 'zzq\u200B@example.com'],
    ['espaço de largura zero no início', '\u200Bzzq@example.com'],
    ['tab no meio', 'zzq\t@example.com'],
    ['quebra de linha no meio', 'zzq\n@example.com'],
    ['ESC (0x1B)', 'zzq\u001B@example.com'],
    ['DEL (0x7F)', 'zzq\u007F@example.com'],
    ['inversão de direção (RLO)', 'zzq\u202E@example.com'],
  ])('%s → recusa', (_caso, valor) => {
    expect(parseEmail(valor)).toBeNull();
  });
});

describe('parseEmail: unicode', () => {
  it.each([
    ['acento na parte local', 'joão@example.com'],
    ['acento no domínio', 'zzq@exämple.com'],
    ['emoji', 'zzq\u{1F600}@example.com'],
    ['letra cirílica parecida com "a"', 'zzq@exаmple.com'],
  ])('%s → recusa (só ASCII; o gateway também não garante)', (_caso, valor) => {
    expect(parseEmail(valor)).toBeNull();
  });

  it('domínio internacional em punycode é aceito', () => {
    expect(parseEmail('zzq@xn--exmple-cua.com')).toBe('zzq@xn--exmple-cua.com');
  });
});

describe('parseEmail: formatos', () => {
  it.each([
    'zzq+tag@example.com',
    "o'zzq@example.com",
    'zzq_ficticio@example.com',
    'zzq@sub.example.co.uk',
    'zzq@123.example.com',
  ])('aceita %j', (valor) => {
    expect(parseEmail(valor)).toBe(valor);
  });

  it.each([
    'zzq.@example.com',
    '.zzq@example.com',
    'zz..q@example.com',
    'zzq@example.c',
    'zzq@-example.com',
    'zzq@example.com.',
    'zzq@[127.0.0.1]',
    '"zzq"@example.com',
    'zzq@localhost',
    'zzq@example.123',
    'zzq@example.com,outro@example.com',
    'zzq@example.com;outro@example.com',
  ])('recusa %j', (valor) => {
    expect(parseEmail(valor)).toBeNull();
  });
});
