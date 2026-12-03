import { amountInWords } from '../../domain/format/amount-in-words';
import { formatBrl, formatCpfOrCnpj, formatDateLong } from '../../domain/format/br';
import type { RenderOptions } from '../../domain/templates';
import type { FormData } from '../../domain/validation/fields';
import {
  CLOSING,
  WITNESSES,
  qualification,
  renderContract,
  type Clause,
  type ContractText,
} from '../shared/contract';
import { lastDayNote, midSentence, months, partyName, sentence } from '../shared/text';
import type { fields } from './schema';
import { meta } from './meta';

export type PrestacaoDeServicosData = FormData<typeof fields>;

/**
 * Valor, forma e vencimento: o vencimento é o que dá data ao "atraso" da cláusula.
 * O `check` do schema garante o campo de cada forma; o erro aqui é só uma rede de segurança.
 */
function paymentParagraphs(data: PrestacaoDeServicosData, value: string): string[] {
  const start = 'Pelos serviços, o CONTRATANTE pagará ao CONTRATADO';
  const terms = data.paymentTerms ? [`Condições de pagamento: ${sentence(data.paymentTerms)}`] : [];
  switch (data.paymentSchedule) {
    case 'unico':
      if (data.dueDate === undefined) throw new Error('prestacao-de-servicos: missing dueDate');
      return [
        `${start} o valor total de ${value}, em parcela única, até ${formatDateLong(data.dueDate)}.`,
        ...terms,
      ];
    case 'mensal':
      if (data.dueDay === undefined) throw new Error('prestacao-de-servicos: missing dueDay');
      return [
        `${start} o valor mensal de ${value}, enquanto este contrato estiver em vigor, até o dia ` +
          `${data.dueDay} de cada mês${lastDayNote(data.dueDay)}.`,
        ...terms,
      ];
    case 'etapas':
      if (data.paymentTerms === undefined) {
        throw new Error('prestacao-de-servicos: missing paymentTerms');
      }
      return [
        `${start} o valor total de ${value}, em parcelas pagas à medida que cada etapa dos ` +
          'serviços for concluída, nas datas e condições abaixo.',
        ...terms,
      ];
  }
}

function clauses(data: PrestacaoDeServicosData): Clause[] {
  const value = `${formatBrl(data.amount)} (${amountInWords(data.amount)})`;
  return [
    {
      title: 'DO OBJETO',
      paragraphs: [
        'Este contrato tem por objeto a prestação, pelo CONTRATADO ao CONTRATANTE, dos seguintes ' +
          'serviços:',
        data.serviceDescription,
      ],
    },
    {
      title: 'DO PRAZO',
      paragraphs: [
        `Este contrato vigora pelo prazo de ${months(data.termMonths)}, a partir de ` +
          `${formatDateLong(data.startDate)}. A prorrogação depende de acordo por escrito entre as ` +
          'partes, e nenhum período contratado poderá ser superior a 4 (quatro) anos (art. 598 do ' +
          'Código Civil).',
      ],
    },
    {
      title: 'DO VALOR E DO PAGAMENTO',
      paragraphs: [
        ...paymentParagraphs(data, value),
        'O atraso no pagamento sujeita o CONTRATANTE a multa de 2% (dois por cento) sobre o valor ' +
          'em atraso, juros de mora de 1% (um por cento) ao mês e correção monetária.',
      ],
    },
    {
      title: 'DAS OBRIGAÇÕES DO CONTRATADO',
      paragraphs: [
        'São obrigações do CONTRATADO: executar os serviços com zelo, diligência e qualidade ' +
          'técnica, nos prazos combinados; informar o CONTRATANTE, sem demora, sobre qualquer fato ' +
          'que possa atrasar ou impedir a execução; manter sigilo sobre as informações do ' +
          'CONTRATANTE a que tiver acesso por causa dos serviços; e arcar com os tributos e encargos ' +
          'que incidam sobre a sua remuneração.',
      ],
    },
    {
      title: 'DAS OBRIGAÇÕES DO CONTRATANTE',
      paragraphs: [
        'São obrigações do CONTRATANTE: fornecer as informações, os materiais e o acesso ' +
          'necessários à execução dos serviços, quando for o caso; efetuar os pagamentos nas datas ' +
          'e condições combinadas; e comunicar ao CONTRATADO, por escrito, qualquer problema na ' +
          'execução dos serviços.',
      ],
    },
    {
      title: 'DA INDEPENDÊNCIA DAS PARTES',
      paragraphs: [
        'O CONTRATADO presta os serviços com autonomia, sem subordinação ao CONTRATANTE e com os ' +
          'seus próprios meios. Este contrato não cria vínculo empregatício entre as partes, nem ' +
          'entre o CONTRATANTE e os empregados ou auxiliares do CONTRATADO.',
      ],
    },
    {
      title: 'DA RESCISÃO',
      paragraphs: [
        'Qualquer das partes pode rescindir este contrato antes do fim do prazo, mediante aviso ' +
          'prévio por escrito com pelo menos 30 (trinta) dias de antecedência. Nesse caso, o ' +
          'CONTRATANTE pagará os serviços prestados até a data da rescisão, de forma proporcional.',
        'O descumprimento de qualquer obrigação deste contrato permite à outra parte rescindi-lo ' +
          'imediatamente, por escrito, sem prejuízo da indenização por perdas e danos.',
      ],
    },
    {
      title: 'DO FORO',
      paragraphs: [
        `Fica eleito o foro da comarca de ${midSentence(data.city)} para resolver as questões ` +
          'decorrentes deste contrato.',
      ],
    },
  ];
}

/** O texto do contrato (como sai no PDF final), separado do desenho para ser fácil de ler e testar. */
export function prestacaoDeServicosText(data: PrestacaoDeServicosData): ContractText {
  return {
    title: 'CONTRATO DE PRESTAÇÃO DE SERVIÇOS',
    parties: [
      { label: 'CONTRATANTE', qualification: qualification(data.clientName, data.clientDocument) },
      {
        label: 'CONTRATADO',
        qualification: qualification(data.providerName, data.providerDocument),
      },
    ],
    intro:
      'As partes acima, doravante chamadas CONTRATANTE e CONTRATADO, celebram este contrato de ' +
      'prestação de serviços, que se rege pelos arts. 593 a 609 do Código Civil e pelas cláusulas ' +
      'seguintes.',
    clauses: clauses(data),
    closing: CLOSING,
    place: `${midSentence(data.city)}, ${formatDateLong(data.signDate)}.`,
    signatures: [
      {
        name: partyName(data.clientName),
        detail: `CONTRATANTE - ${formatCpfOrCnpj(data.clientDocument)}`,
      },
      {
        name: partyName(data.providerName),
        detail: `CONTRATADO - ${formatCpfOrCnpj(data.providerDocument)}`,
      },
      ...WITNESSES,
    ],
  };
}

export async function render(
  data: PrestacaoDeServicosData,
  options: RenderOptions,
): Promise<Uint8Array> {
  return renderContract(prestacaoDeServicosText(data), meta.name, options);
}
