import { isValidIsoDate } from '../validation/br';

/**
 * Formatação para o PDF (o inverso dos normalizadores de validation/br.ts).
 * Recebem valores JÁ validados e normalizados; valor fora do formato é erro de
 * programação, então lança em vez de devolver algo meio formatado.
 */

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;

/** "52998224725" → "529.982.247-25". */
export function formatCpf(cpf: string): string {
  if (!/^\d{11}$/.test(cpf)) throw new Error('formatCpf: expected 11 digits');
  return `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;
}

/** "12ABC34501DE35" → "12.ABC.345/01DE-35" (vale para o CNPJ numérico e o alfanumérico). */
export function formatCnpj(cnpj: string): string {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj)) throw new Error('formatCnpj: expected 14 chars');
  return `${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
}

/** Saída do `cpfOrCnpjField` (11 ou 14 caracteres) com o rótulo certo: "CPF 529.982.247-25". */
export function formatCpfOrCnpj(value: string): string {
  return value.length === 11 ? `CPF ${formatCpf(value)}` : `CNPJ ${formatCnpj(value)}`;
}

/** "01310100" → "01310-100". */
export function formatCep(cep: string): string {
  if (!/^\d{8}$/.test(cep)) throw new Error('formatCep: expected 8 digits');
  return `${cep.slice(0, 5)}-${cep.slice(5)}`;
}

/** 123456 → "R$ 1.234,56". */
export function formatBrl(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('formatBrl: invalid cents');
  const reais = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const centavos = (cents % 100).toString().padStart(2, '0');
  return `R$ ${reais},${centavos}`;
}

/** "2026-12-03" → "3 de dezembro de 2026"; dia 1 vira "1º" (uso formal). */
export function formatDateLong(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  if (!match || !month || !isValidIsoDate(iso))
    throw new Error('formatDateLong: expected AAAA-MM-DD');
  const day = Number(match[3]);
  return `${day === 1 ? '1º' : day} de ${month} de ${match[1]}`;
}
