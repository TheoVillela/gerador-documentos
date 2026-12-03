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

interface Paragraph {
  text: string;
  /** Só sai no PDF pago; na prévia vira a caixa de `PdfBuilder.locked`. */
  locked: boolean;
}

/** Os parágrafos do recibo, na ordem, marcando o que é bloqueado na prévia. */
function reciboSections(data: ReciboData): Paragraph[] {
  // Quem recebe com CNPJ é uma empresa: "Recebemos".
  const company = data.receiverDocument.length === 14;
  const verb = company ? 'Recebemos' : 'Recebi';
  // O documento é aposto (entre vírgulas); sem ele, nada de vírgula entre verbo e objeto.
  const payerDocument = data.payerDocument ? `, ${formatCpfOrCnpj(data.payerDocument)},` : '';
  return [
    {
      text: sentence(
        `${verb} de ${data.payerName}${payerDocument} a importância de ${formatBrl(data.amount)} ` +
          `(${amountInWords(data.amount)}), referente ao pagamento de ${data.description}`,
      ),
      locked: false,
    },
    { text: `Forma de pagamento: ${PAYMENT_METHOD_LABELS[data.paymentMethod]}.`, locked: false },
    {
      // A quitação é o que dá valor ao recibo: só no PDF pago.
      text: `Para maior clareza, ${company ? 'firmamos' : 'firmo'} o presente recibo, dando plena quitação do valor acima.`,
      locked: true,
    },
    { text: `${data.city}, ${formatDateLong(data.date)}.`, locked: false },
  ];
}

/** O texto do recibo (como sai no PDF final), separado do desenho para ser fácil de ler e testar. */
export function reciboParagraphs(data: ReciboData): string[] {
  return reciboSections(data).map((p) => p.text);
}

export async function render(data: ReciboData, options: RenderOptions): Promise<Uint8Array> {
  const pdf = await PdfBuilder.create({
    title: meta.name, // nunca dado da pessoa nos metadados
    preview: options.preview,
    createdAt: options.createdAt,
  });
  pdf.heading('RECIBO').field('Valor', formatBrl(data.amount)).space();
  for (const { text, locked } of reciboSections(data)) {
    if (locked) pdf.locked((p) => p.paragraph(text));
    else pdf.paragraph(text);
  }
  // Assinatura (nome e documento de quem recebe): só no PDF pago.
  pdf.locked((p) => p.signature(data.receiverName, formatCpfOrCnpj(data.receiverDocument)));
  return pdf.finish();
}
