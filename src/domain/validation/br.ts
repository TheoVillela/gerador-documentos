/**
 * Validadores brasileiros, puros (sem Zod): usados pelos schemas dos campos
 * e, no navegador, pelo formulário. Cada `normalize*` aceita o valor com ou sem
 * máscara e devolve só o que importa; `null` quando o formato não serve.
 */

const onlyDigits = (value: string) => value.replace(/\D/g, '');

/** "123.456.789-09" ou "12345678909" → "12345678909". */
export function normalizeCpf(value: string): string | null {
  if (!/^[\d.\-\s]*$/.test(value)) return null;
  const digits = onlyDigits(value);
  return digits.length === 11 ? digits : null;
}

export function isValidCpf(value: string): boolean {
  const cpf = normalizeCpf(value);
  if (!cpf || /^(\d)\1{10}$/.test(cpf)) return false;
  const d = [...cpf].map(Number);
  const dv = (length: number) => {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += d[i] * (length + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return dv(9) === d[9] && dv(10) === d[10];
}

/** CPF válido → só dígitos; inválido → `null`. */
export function parseCpf(value: string): string | null {
  return isValidCpf(value) ? normalizeCpf(value) : null;
}

/**
 * CNPJ, já no formato alfanumérico (Receita Federal, a partir de julho de 2026):
 * 12 caracteres [0-9A-Z] + 2 dígitos verificadores. O CNPJ só numérico continua válido.
 * "12.ABC.345/01DE-35" → "12ABC34501DE35".
 */
export function normalizeCnpj(value: string): string | null {
  if (!/^[\dA-Za-z./\-\s]*$/.test(value)) return null;
  const cnpj = value.replace(/[./\-\s]/g, '').toUpperCase();
  return /^[\dA-Z]{12}\d{2}$/.test(cnpj) ? cnpj : null;
}

const CNPJ_WEIGHTS = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

export function isValidCnpj(value: string): boolean {
  const cnpj = normalizeCnpj(value);
  if (!cnpj || /^(.)\1{13}$/.test(cnpj)) return false;
  // Valor de cada caractere = código ASCII − 48 (dígitos 0 a 9, letras A=17 até Z=42).
  const v = [...cnpj].map((c) => c.charCodeAt(0) - 48);
  const dv = (length: number) => {
    const weights = CNPJ_WEIGHTS.slice(CNPJ_WEIGHTS.length - length);
    const sum = weights.reduce((acc, w, i) => acc + w * v[i], 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return dv(12) === v[12] && dv(13) === v[13];
}

/** CNPJ válido → sem máscara, maiúsculo; inválido → `null`. */
export function parseCnpj(value: string): string | null {
  return isValidCnpj(value) ? normalizeCnpj(value) : null;
}

/** "01310-100" ou "01310100" → "01310100". */
export function normalizeCep(value: string): string | null {
  if (!/^[\d\-.\s]*$/.test(value)) return null;
  const digits = onlyDigits(value);
  return digits.length === 8 ? digits : null;
}

/**
 * Valor digitado em reais → centavos (inteiro). Aceita "1.234,56", "R$ 1.234,56",
 * "1234,5", "1234". `null` se não for um valor em reais bem formado.
 */
export function parseBrlToCents(value: string): number | null {
  const match = /^(?:R\$\s?)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const reais = Number(match[1].replace(/\./g, ''));
  const cents = Number((match[2] ?? '0').padEnd(2, '0'));
  const total = reais * 100 + cents;
  return Number.isSafeInteger(total) ? total : null;
}

/** "AAAA-MM-DD" que existe no calendário (recusa 2026-02-30). */
export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-01-31" → "31/01/2026" (sem fuso: é só texto). */
export function formatIsoDateBr(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  return `${pad(day)}/${pad(month)}/${year}`;
}

/**
 * Caracteres aceitos em texto livre, em faixas EXPLÍCITAS (allowlist):
 * - ASCII: letras, dígitos, espaço e pontuação comum;
 * - Latin-1 (À a ÿ, sem × e ÷): acentos do português e de nomes estrangeiros;
 * - do Latin Extended-A, só o que a fonte padrão do PDF (WinAnsi) desenha: Œ œ Š š Ÿ Ž ž;
 * - º ª ° § e tipografia comum: aspas curvas, travessões, marcador (•).
 * Tudo o que entra aqui precisa existir na fonte do PDF (Times/Helvetica, codificação
 * WinAnsi): o teste de cobertura em tests/unit/domain/pdf garante isso.
 * Fora: emoji, outros alfabetos, letras de largura total, ligaduras, caracteres
 * de controle e invisíveis, e marcas combinantes soltas (texto "zalgo").
 */
const TEXT_CHARS = String.raw`A-Za-z0-9 .,;:!?'"()\[\]\-/\\&%@#$*+=_\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u00AA\u00BA\u00B0\u00A7\u201C\u201D\u2018\u2019\u2013\u2014\u2022`;
const SINGLE_LINE_CHAR = new RegExp(`^[${TEXT_CHARS}]$`, 'u');
const MULTI_LINE_CHAR = new RegExp(`^[${TEXT_CHARS}\\n]$`, 'u');

/**
 * Normaliza para comparar e gravar, consertando o que costuma vir em texto colado
 * do Word ou do celular (para a pessoa não ser travada por algo que não vê):
 * - NFC (acento composto) e quebras de linha `\n`;
 * - espaço não separável e tabulação viram espaço;
 * - invisíveis somem: hífen suave, largura zero (ZWSP, ZWNJ, ZWJ) e BOM;
 * - reticências tipográficas viram `...`;
 * - 3 ou mais quebras de linha seguidas viram 2 (evita páginas em branco no PDF);
 * - sem espaços nas pontas.
 */
export function normalizeText(value: string): string {
  return value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u202F\t]/g, ' ')
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u2026/g, '...')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Primeiro caractere fora da lista permitida, ou `null` se o texto todo é aceito. */
export function firstDisallowedChar(value: string, multiline: boolean): string | null {
  const allowed = multiline ? MULTI_LINE_CHAR : SINGLE_LINE_CHAR;
  for (const char of value) {
    if (!allowed.test(char)) return char;
  }
  return null;
}

export function hasOnlyAllowedChars(value: string, multiline: boolean): boolean {
  return firstDisallowedChar(value, multiline) === null;
}
