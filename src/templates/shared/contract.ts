/**
 * Peças comuns aos contratos (aluguel, prestação de serviços): qualificação das
 * partes e o desenho padrão de um contrato com cláusulas. Fica em src/templates (não no domínio): é texto e layout de documento,
 * não regra do núcleo.
 */
import { formatCnpj, formatCpf } from '../../domain/format/br';
import { PdfBuilder } from '../../domain/pdf';
import type { RenderOptions } from '../../domain/templates';
import { midSentence, partyName } from './text';

export interface Clause {
  /** Ex.: "DO OBJETO" (o número é posto pelo desenho, na ordem da lista). */
  title: string;
  paragraphs: string[];
}

export interface Signatory {
  name: string;
  detail?: string;
}

/** O texto completo de um contrato, como sai no PDF final. */
export interface ContractText {
  title: string;
  parties: { label: string; qualification: string }[];
  intro: string;
  clauses: Clause[];
  closing: string;
  /** "Cidade, data." */
  place: string;
  signatures: Signatory[];
}

/**
 * "Fulano, inscrito(a) no CPF sob o nº ..., residente e domiciliado(a) em ...".
 * Com CNPJ (14 caracteres, saída do `cpfOrCnpjField`), qualifica como pessoa jurídica.
 */
export function qualification(rawName: string, document: string, address?: string): string {
  const name = partyName(rawName);
  if (document.length === 11) {
    const where = address ? `, residente e domiciliado(a) em ${midSentence(address)}` : '';
    return `${name}, inscrito(a) no CPF sob o nº ${formatCpf(document)}${where}.`;
  }
  const where = address ? `, com sede em ${midSentence(address)}` : '';
  return `${name}, pessoa jurídica inscrita no CNPJ sob o nº ${formatCnpj(document)}${where}.`;
}

/** Linhas em branco para duas testemunhas (o site não coleta dados de terceiros). */
export const WITNESSES: readonly Signatory[] = [
  { name: 'TESTEMUNHA 1', detail: 'Nome e CPF:' },
  { name: 'TESTEMUNHA 2', detail: 'Nome e CPF:' },
];

export const CLOSING =
  'E, por estarem de acordo, as partes assinam este contrato em 2 (duas) vias de igual teor, ' +
  'na presença de 2 (duas) testemunhas.';

export const clauseHeading = (index: number, title: string) => `CLÁUSULA ${index + 1}ª – ${title}`;

/**
 * Desenha o contrato. Na prévia ficam visíveis o título, as partes, a introdução,
 * a 1ª cláusula e o local/data; o resto (o texto padrão, que é o que dá valor ao
 * contrato) e as assinaturas ficam em DUAS caixas bloqueadas. O número de caixas é
 * sempre o mesmo, em qualquer contrato: não revela quantas cláusulas existem.
 */
export async function renderContract(
  text: ContractText,
  documentName: string,
  options: RenderOptions,
): Promise<Uint8Array> {
  const pdf = await PdfBuilder.create({
    title: documentName, // nunca dado da pessoa nos metadados
    preview: options.preview,
    createdAt: options.createdAt,
  });
  pdf.heading(text.title);
  for (const party of text.parties) pdf.field(party.label, party.qualification);
  pdf.space().paragraph(text.intro);

  const [first, ...rest] = text.clauses;
  if (first) drawClause(pdf, first, 0);
  pdf.locked((p) => {
    rest.forEach((clause, i) => drawClause(p, clause, i + 1));
    p.space().paragraph(text.closing);
  });
  pdf.paragraph(text.place);
  pdf.locked((p) => {
    for (const s of text.signatures) p.signature(s.name, s.detail);
  });
  return pdf.finish();
}

function drawClause(pdf: PdfBuilder, clause: Clause, index: number) {
  pdf.subheading(clauseHeading(index, clause.title));
  for (const paragraph of clause.paragraphs) pdf.paragraph(paragraph);
}
