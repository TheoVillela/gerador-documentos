import { formatCep, formatCpf, formatDateLong } from '../../domain/format/br';
import { PdfBuilder } from '../../domain/pdf';
import type { RenderOptions } from '../../domain/templates';
import type { FormData } from '../../domain/validation/fields';
import { midSentence, partyName } from '../shared/text';
import type { fields } from './schema';
import { meta } from './meta';

export type DeclaracaoDeResidenciaData = FormData<typeof fields>;

export interface DeclaracaoText {
  title: string;
  /** A declaração em si: só no PDF pago. */
  declaration: string[];
  /** "Cidade, data." (visível na prévia). */
  place: string;
  signature: { name: string; detail: string };
}

/** O texto da declaração (como sai no PDF final), separado do desenho para ser fácil de ler e testar. */
export function declaracaoText(data: DeclaracaoDeResidenciaData): DeclaracaoText {
  const name = partyName(data.declarantName);
  const purpose = data.purpose
    ? `para fins de ${midSentence(data.purpose)}`
    : 'para os devidos fins';
  return {
    title: 'DECLARAÇÃO DE RESIDÊNCIA',
    declaration: [
      `Eu, ${name}, inscrito(a) no CPF sob o nº ${formatCpf(data.declarantCpf)}, ` +
        `declaro, ${purpose} e sob as penas da lei, que resido no endereço ` +
        `${midSentence(data.address)}, CEP ${formatCep(data.cep)}.`,
      // Art. 3º da Lei 7.115/1983: a declaração deve mencionar a responsabilidade de quem declara.
      'Declaro estar ciente de que esta declaração se presume verdadeira (art. 1º da Lei nº ' +
        '7.115/1983) e de que, se for falsa, estarei sujeito(a) às sanções civis, administrativas ' +
        'e criminais previstas na legislação (art. 2º da Lei nº 7.115/1983), inclusive ao crime ' +
        'de falsidade ideológica (art. 299 do Código Penal).',
    ],
    place: `${midSentence(data.city)}, ${formatDateLong(data.date)}.`,
    signature: { name, detail: `CPF ${formatCpf(data.declarantCpf)}` },
  };
}

/**
 * Na prévia ficam visíveis só o título e o local/data: a declaração e a assinatura
 * são o documento inteiro, então saem em duas caixas bloqueadas.
 */
export async function render(
  data: DeclaracaoDeResidenciaData,
  options: RenderOptions,
): Promise<Uint8Array> {
  const text = declaracaoText(data);
  const pdf = await PdfBuilder.create({
    title: meta.name, // nunca dado da pessoa nos metadados
    preview: options.preview,
    createdAt: options.createdAt,
  });
  pdf.heading(text.title).space();
  pdf.locked((p) => {
    for (const paragraph of text.declaration) p.paragraph(paragraph);
  });
  pdf.space().paragraph(text.place);
  pdf.locked((p) => p.signature(text.signature.name, text.signature.detail));
  return pdf.finish();
}
