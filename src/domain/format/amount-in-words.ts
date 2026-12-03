/**
 * Valor em reais por extenso, como se escreve em recibo e contrato:
 * 150_00 → "cento e cinquenta reais"; 2_500_50 → "dois mil e quinhentos reais e
 * cinquenta centavos"; 1_000_000_00 → "um milhão de reais".
 */

const UNITS = [
  '',
  'um',
  'dois',
  'três',
  'quatro',
  'cinco',
  'seis',
  'sete',
  'oito',
  'nove',
  'dez',
  'onze',
  'doze',
  'treze',
  'catorze',
  'quinze',
  'dezesseis',
  'dezessete',
  'dezoito',
  'dezenove',
];
const TENS = [
  '',
  '',
  'vinte',
  'trinta',
  'quarenta',
  'cinquenta',
  'sessenta',
  'setenta',
  'oitenta',
  'noventa',
];
const HUNDREDS = [
  '',
  'cento',
  'duzentos',
  'trezentos',
  'quatrocentos',
  'quinhentos',
  'seiscentos',
  'setecentos',
  'oitocentos',
  'novecentos',
];

/** Escalas acima de mil: [singular, plural]. */
const SCALES = [
  ['bilhão', 'bilhões'],
  ['milhão', 'milhões'],
] as const;

/** Limite aceito: R$ 999.999.999.999,99 (muito acima do teto do `moneyField`). */
const MAX_CENTS = 999_999_999_999_99;

/** 1 a 999. */
function hundredsInWords(n: number): string {
  if (n === 100) return 'cem';
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h > 0) parts.push(HUNDREDS[h]);
  if (rest > 0 && rest < 20) parts.push(UNITS[rest]);
  if (rest >= 20) {
    const t = Math.floor(rest / 10);
    const u = rest % 10;
    parts.push(u > 0 ? `${TENS[t]} e ${UNITS[u]}` : TENS[t]);
  }
  return parts.join(' e ');
}

/** Inteiro de 1 a 999.999.999.999 por extenso. */
function integerInWords(n: number): string {
  // Grupos de 3 dígitos, do maior para o menor: bilhões, milhões, milhares, unidades.
  const groups = [
    Math.floor(n / 1e9) % 1000,
    Math.floor(n / 1e6) % 1000,
    Math.floor(n / 1e3) % 1000,
    n % 1000,
  ];
  const lastNonZero = groups.findLastIndex((g) => g > 0);
  let out = '';
  let previous = -1; // índice do último grupo já escrito
  groups.forEach((g, i) => {
    if (g === 0) return;
    let words: string;
    if (i < 2) {
      const [singular, plural] = SCALES[i];
      words = g === 1 ? `um ${singular}` : `${hundredsInWords(g)} ${plural}`;
    } else if (i === 2) {
      words = g === 1 ? 'mil' : `${hundredsInWords(g)} mil`; // "mil", nunca "um mil"
    } else {
      words = hundredsInWords(g);
    }
    if (previous >= 0) {
      // "mil e quinhentos", "um milhão e duzentos mil": "e" antes do último grupo
      // quando ele é redondo (< 100 ou centena exata). Senão: vírgula depois de
      // milhão/bilhão ("um milhão, duzentos e trinta mil") e espaço depois de mil
      // ("mil duzentos e trinta").
      const round = g < 100 || g % 100 === 0;
      if (i === lastNonZero && round) out += ' e ';
      else out += previous < 2 ? ', ' : ' ';
    }
    out += words;
    previous = i;
  });
  return out;
}

export function amountInWords(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_CENTS) {
    throw new Error('amountInWords: invalid cents');
  }
  const reais = Math.floor(cents / 100);
  const centavos = cents % 100;
  if (reais === 0 && centavos === 0) return 'zero reais';

  const parts: string[] = [];
  if (reais > 0) {
    const words = integerInWords(reais);
    // "um milhão de reais", "dois bilhões de reais": "de" quando termina em milhão/bilhão.
    const of = reais % 1_000_000 === 0 ? ' de' : '';
    parts.push(`${words}${of} ${reais === 1 ? 'real' : 'reais'}`);
  }
  if (centavos > 0) {
    parts.push(`${hundredsInWords(centavos)} ${centavos === 1 ? 'centavo' : 'centavos'}`);
  }
  return parts.join(' e ');
}
