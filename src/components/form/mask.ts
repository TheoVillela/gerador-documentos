/**
 * Máscaras de digitação (CPF, CNPJ, CEP), sem DOM: recebem o texto do campo e
 * devolvem o texto formatado. A validação de verdade é do schema; a máscara só
 * ajuda a digitar e nunca decide se o valor é válido.
 */
import type { FieldMeta } from '../../domain/validation/fields';

const CPF_MASK = '000.000.000-00';
/** CNPJ alfanumérico (Receita, julho de 2026): 12 letras ou dígitos + 2 dígitos. */
const CNPJ_MASK = 'AA.AAA.AAA/AAAA-00';

/**
 * Rótulo no começo do texto colado: "CPF:", "cnpj -", "CPF " etc. O separador (`:`, `-`
 * ou espaço) é obrigatório: o CNPJ alfanumérico pode COMEÇAR com "CPF" ou "CNPJ"
 * ("CPF12345000131"), e sem separador essas letras fazem parte do número.
 */
const LABEL_PREFIX = /^\s*(?:CPF|CNPJ)(?:\s*[:-]\s*|\s+)/i;

const fitsSlot = (slot: string, char: string) =>
  slot === '0' ? /[0-9]/.test(char) : /[0-9A-Z]/.test(char);

/**
 * Aplica um modelo de máscara: `0` = dígito, `A` = letra ou dígito, o resto é literal.
 * Pontuação digitada pela pessoa é ignorada (a máscara põe a sua); caractere que não
 * cabe na posição é descartado; o que passa do tamanho do modelo é cortado.
 * Literal só entra quando ainda há caractere depois dele (apagar não "trava").
 */
export function applyMask(value: string, mask: string): string {
  const raw = [...value.toUpperCase()].filter((c) => /[0-9A-Z]/.test(c));
  let out = '';
  let r = 0;
  for (const slot of mask) {
    if (r >= raw.length) break;
    if (slot !== '0' && slot !== 'A') {
      out += slot;
      continue;
    }
    while (r < raw.length && !fitsSlot(slot, raw[r])) r++;
    if (r >= raw.length) break;
    out += raw[r++];
  }
  // Literal no fim sem nada depois (ex.: todos os caracteres restantes foram descartados).
  return out.replace(/[^0-9A-Z]+$/, '');
}

/**
 * CPF ou CNPJ no mesmo campo: até 11 dígitos é CPF; com letra ou mais de 11
 * caracteres vira CNPJ (a máscara muda enquanto a pessoa digita).
 */
export function maskCpfOrCnpj(value: string): string {
  // Texto colado com rótulo ("CPF: 529...") não pode virar CNPJ alfanumérico "CPF529...".
  const unlabeled = value.replace(LABEL_PREFIX, '');
  const raw = unlabeled.toUpperCase().replace(/[^0-9A-Z]/g, '');
  const looksLikeCpf = raw.length <= 11 && /^[0-9]*$/.test(raw);
  return applyMask(unlabeled, looksLikeCpf ? CPF_MASK : CNPJ_MASK);
}

/** Máscara do campo, ou `null` se o campo é texto livre. */
export function maskFor(meta: FieldMeta): ((value: string) => string) | null {
  switch (meta.kind) {
    case 'cpf':
    case 'cnpj':
    case 'cep': {
      const { mask } = meta;
      return (value) => applyMask(value, mask);
    }
    case 'cpfOrCnpj':
      return maskCpfOrCnpj;
    default:
      return null;
  }
}
