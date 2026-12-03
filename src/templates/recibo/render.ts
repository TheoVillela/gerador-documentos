import { amountInWords } from '../../domain/format/amount-in-words';
import { formatBrl, formatCpfOrCnpj, formatDateLong } from '../../domain/format/br';
import { PdfBuilder } from '../../domain/pdf';
import type { RenderOptions } from '../../domain/templates';
import type { FormData } from '../../domain/validation/fields';
import { PAYMENT_METHOD_LABELS, type fields } from './schema';
import { meta } from './meta';

export type ReciboData = FormData<typeof fields>;

/** Fecha a frase sem duplicar a pontuação que a pessoa já digitou. */
function sentence(text: string): string {
  return /[.!?]["”’)]?$/.test(text) ? text : `${text}.`;
}

/** O texto do recibo, separado do desenho para ser fácil de ler e testar. */
export function reciboParagraphs(data: ReciboData): string[] {
  // Quem recebe com CNPJ é uma empresa: "Recebemos".
  const company = data.receiverDocument.length === 14;
  const verb = company ? 'Recebemos' : 'Recebi';
  // O documento é aposto (entre vírgulas); sem ele, nada de vírgula entre verbo e objeto.
  const payerDocument = data.payerDocument ? `, ${formatCpfOrCnpj(data.payerDocument)},` : '';
  return [
    sentence(
      `${verb} de ${data.payerName}${payerDocument} a importância de ${formatBrl(data.amount)} ` +
        `(${amountInWords(data.amount)}), referente ao pagamento de ${data.description}`,
    ),
    `Forma de pagamento: ${PAYMENT_METHOD_LABELS[data.paymentMethod]}.`,
    `Para maior clareza, ${company ? 'firmamos' : 'firmo'} o presente recibo, dando plena quitação do valor acima.`,
    `${data.city}, ${formatDateLong(data.date)}.`,
  ];
}

export async function render(data: ReciboData, options: RenderOptions): Promise<Uint8Array> {
  const pdf = await PdfBuilder.create({
    title: meta.name, // nunca dado da pessoa nos metadados
    watermark: options.watermark,
    createdAt: options.createdAt,
  });
  pdf.heading('RECIBO').field('Valor', formatBrl(data.amount)).space();
  for (const text of reciboParagraphs(data)) pdf.paragraph(text);
  pdf.signature(data.receiverName, formatCpfOrCnpj(data.receiverDocument));
  return pdf.finish();
}
