import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  TOKEN_BYTES,
  generateToken,
  hashToken,
  isValidTokenFormat,
} from '../../../src/domain/token';

const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const HEX_64 = /^[0-9a-f]{64}$/;

/** Token fixo e fictício com formato válido (43 caracteres base64url). */
const FIXED_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCde';

/** SHA-256 calculado por outra implementação (node:crypto), para não confiar no código testado. */
function sha256HexIndependent(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

describe('generateToken', () => {
  it('usa 32 bytes de aleatoriedade', () => {
    expect(TOKEN_BYTES).toBe(32);
  });

  it('gera 43 caracteres base64url, sem padding', () => {
    const token = generateToken();

    expect(token).toHaveLength(43);
    expect(token).toMatch(BASE64URL_43);
  });

  it('não contém +, / nem = (seguro para URL)', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateToken()).not.toMatch(/[+/=]/);
    }
  });

  it('decodificado dá exatamente 32 bytes', () => {
    const token = generateToken();

    const bytes = Buffer.from(token, 'base64url');

    expect(bytes).toHaveLength(32);
    expect(bytes.toString('base64url')).toBe(token);
  });

  it('dois tokens gerados em sequência são diferentes', () => {
    expect(generateToken()).not.toBe(generateToken());
  });

  it('1000 tokens gerados não se repetem', () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => generateToken()));

    expect(tokens.size).toBe(1000);
  });

  it('todo token gerado passa na checagem de formato', () => {
    for (let i = 0; i < 200; i++) {
      expect(isValidTokenFormat(generateToken())).toBe(true);
    }
  });
});

describe('isValidTokenFormat', () => {
  it('aceita um token gerado', () => {
    expect(isValidTokenFormat(generateToken())).toBe(true);
  });

  it('aceita um token de 43 caracteres com - e _', () => {
    expect(FIXED_TOKEN).toHaveLength(43);
    expect(isValidTokenFormat(FIXED_TOKEN)).toBe(true);
  });

  it.each([
    { caso: 'vazio', token: '' },
    { caso: 'com 42 caracteres', token: 'a'.repeat(42) },
    { caso: 'com 44 caracteres', token: 'a'.repeat(44) },
    { caso: 'com padding =', token: 'a'.repeat(42) + '=' },
    { caso: 'com + (base64 comum)', token: 'a'.repeat(42) + '+' },
    { caso: 'com / (base64 comum)', token: 'a'.repeat(42) + '/' },
    { caso: 'com espaço no meio', token: 'a'.repeat(21) + ' ' + 'a'.repeat(21) },
    { caso: 'com espaço no fim', token: 'a'.repeat(43) + ' ' },
    { caso: 'com espaço no início', token: ' ' + 'a'.repeat(43) },
    { caso: 'com quebra de linha no fim', token: 'a'.repeat(43) + '\n' },
    { caso: 'com acento', token: 'a'.repeat(42) + 'é' },
    { caso: 'com ponto', token: 'a'.repeat(42) + '.' },
    { caso: 'com tentativa de path traversal', token: '../' + 'a'.repeat(40) },
    { caso: 'com aspas e SQL', token: "'OR'1'='1" + 'a'.repeat(34) },
  ])('rejeita token $caso', ({ token }) => {
    expect(isValidTokenFormat(token)).toBe(false);
  });
});

describe('hashToken', () => {
  it('devolve SHA-256 em 64 caracteres hexadecimais minúsculos', async () => {
    const hash = await hashToken(generateToken());

    expect(hash).toMatch(HEX_64);
  });

  it('confere com o SHA-256 calculado de forma independente (node:crypto)', async () => {
    const expected = sha256HexIndependent(FIXED_TOKEN);

    const hash = await hashToken(FIXED_TOKEN);

    expect(hash).toBe(expected);
  });

  it('confere com node:crypto também para um token gerado', async () => {
    const token = generateToken();

    expect(await hashToken(token)).toBe(sha256HexIndependent(token));
  });

  it('é determinístico: o mesmo token dá sempre o mesmo hash', async () => {
    const token = generateToken();

    const first = await hashToken(token);
    const second = await hashToken(token);

    expect(second).toBe(first);
  });

  it('tokens diferentes dão hashes diferentes', async () => {
    const a = generateToken();
    const b = generateToken();

    expect(await hashToken(a)).not.toBe(await hashToken(b));
  });

  it('o hash não contém o token puro (o banco nunca vê o token)', async () => {
    const token = generateToken();

    const hash = await hashToken(token);

    expect(hash).not.toContain(token);
  });

  it.each([
    { caso: 'vazio', token: '' },
    { caso: 'curto demais', token: 'a'.repeat(42) },
    { caso: 'com caractere fora do alfabeto', token: 'a'.repeat(42) + '+' },
    { caso: 'com espaços em volta', token: ` ${'a'.repeat(43)} ` },
  ])('recusa token $caso com TypeError', async ({ token }) => {
    await expect(hashToken(token)).rejects.toThrow(TypeError);
  });
});
