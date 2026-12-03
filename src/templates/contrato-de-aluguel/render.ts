import { amountInWords } from '../../domain/format/amount-in-words';
import { formatBrl, formatCep, formatCpfOrCnpj, formatDateLong } from '../../domain/format/br';
import type { RenderOptions } from '../../domain/templates';
import type { FormData } from '../../domain/validation/fields';
import {
  CLOSING,
  WITNESSES,
  qualification,
  renderContract,
  type Clause,
  type ContractText,
  type Signatory,
} from '../shared/contract';
import { lastDayNote, midSentence, months, partyName } from '../shared/text';
import type { AdjustmentIndex, fields } from './schema';
import { meta } from './meta';

export type ContratoDeAluguelData = FormData<typeof fields>;

const LAW = 'Lei nº 8.245/1991';

const INDEX_NAMES: Record<AdjustmentIndex, string> = {
  igpm: 'Índice Geral de Preços – Mercado (IGP-M), da Fundação Getulio Vargas',
  ipca: 'Índice Nacional de Preços ao Consumidor Amplo (IPCA), do IBGE',
  inpc: 'Índice Nacional de Preços ao Consumidor (INPC), do IBGE',
};

const RENTS_IN_WORDS = ['', '1 (um) aluguel', '2 (dois) aluguéis', '3 (três) aluguéis'] as const;

/** Linha em branco para preencher à mão (o site não coleta dados do fiador). */
const BLANK = '_'.repeat(45);

function guaranteeParagraphs(data: ContratoDeAluguelData): string[] {
  switch (data.guarantee) {
    case 'caucao': {
      // O `check` do schema exige `depositRents` na caução; o erro aqui é só uma rede de segurança.
      if (data.depositRents === undefined) {
        throw new Error('contrato-de-aluguel: missing depositRents');
      }
      const deposit = data.rentAmount * data.depositRents;
      return [
        'Em garantia das obrigações deste contrato, o LOCATÁRIO presta caução em dinheiro ' +
          `equivalente a ${RENTS_IN_WORDS[data.depositRents]}, ou seja, ${formatBrl(deposit)} ` +
          `(${amountInWords(deposit)}), comprovada por recibo do LOCADOR e depositada em ` +
          'caderneta de poupança, revertendo em favor do LOCATÁRIO os rendimentos (art. 38, § 2º).',
        'Ao fim da locação, a caução será devolvida ao LOCATÁRIO com os rendimentos, descontados os ' +
          'débitos deste contrato que ele tiver deixado de pagar.',
      ];
    }
    case 'fiador':
      return [
        'Em garantia das obrigações deste contrato, o FIADOR abaixo identificado, que também assina ' +
          'este contrato, responde solidariamente com o LOCATÁRIO por todas as obrigações dele até a ' +
          'efetiva devolução do imóvel (art. 39), renunciando ao benefício de ordem (arts. 827 e ' +
          '828, I e II, do Código Civil).',
        'Se o FIADOR for casado, salvo no regime da separação absoluta de bens, o cônjuge também ' +
          'deve assinar este contrato (art. 1.647, III, do Código Civil).',
        // LGPD: o site não coleta dados de terceiros; as partes preenchem à mão.
        `Nome do FIADOR: ${BLANK}`,
        `CPF do FIADOR: ${BLANK}`,
        `Endereço do FIADOR: ${BLANK}`,
      ];
    case 'seguro-fianca':
      return [
        'Em garantia das obrigações deste contrato, o LOCATÁRIO contratará e manterá em vigor, ' +
          'durante toda a locação, seguro de fiança locatícia que cubra a totalidade das suas ' +
          'obrigações (art. 41), entregando cópia da apólice ao LOCADOR.',
      ];
    case 'sem-garantia':
      return [
        'Esta locação não tem garantia. Por isso, o aluguel é pago antecipadamente, no mês a que se ' +
          'refere, como previsto na Cláusula 3ª (art. 42).',
      ];
  }
}

function earlyReturnParagraph(penaltyRents: number): string {
  if (penaltyRents === 0) {
    return (
      'O LOCATÁRIO poderá devolver o imóvel antes do fim do prazo sem pagar multa, desde que avise ' +
      'o LOCADOR por escrito com pelo menos 30 (trinta) dias de antecedência.'
    );
  }
  return (
    `Se devolver o imóvel antes do fim do prazo, o LOCATÁRIO pagará multa equivalente a ` +
    `${RENTS_IN_WORDS[penaltyRents]} ${penaltyRents === 1 ? 'vigente' : 'vigentes'} na data da devolução, reduzida proporcionalmente ` +
    'ao tempo do contrato já cumprido (art. 4º), e deverá avisar o LOCADOR por escrito com pelo ' +
    'menos 30 (trinta) dias de antecedência. O LOCATÁRIO fica dispensado da multa se a devolução ' +
    'decorrer de transferência, pelo seu empregador, para prestar serviços em outra localidade, ' +
    'mantido o mesmo aviso de 30 (trinta) dias (art. 4º, parágrafo único).'
  );
}

function clauses(data: ContratoDeAluguelData): Clause[] {
  const residential = data.purpose === 'residencial';
  const property = `${midSentence(data.propertyAddress)}, CEP ${formatCep(data.propertyCep)}`;
  // Sem garantia, o aluguel pode ser cobrado antecipado (art. 42); com garantia, paga-se o mês vencido.
  const due =
    data.guarantee === 'sem-garantia'
      ? `antecipadamente, até o dia ${data.dueDay} do mês vincendo${lastDayNote(data.dueDay)} (art. 42)`
      : `até o dia ${data.dueDay} do mês seguinte ao vencido${lastDayNote(data.dueDay)}`;
  return [
    {
      title: 'DO OBJETO',
      paragraphs: [
        residential
          ? `O LOCADOR dá em locação ao LOCATÁRIO o imóvel situado em ${property}, para uso ` +
            'exclusivamente residencial, destinado à moradia do LOCATÁRIO e de sua família.'
          : `O LOCADOR dá em locação ao LOCATÁRIO o imóvel situado em ${property}, para uso não ` +
            'residencial (comercial), em atividade lícita e compatível com a legislação municipal e ' +
            'com as normas do condomínio, se houver, cabendo ao LOCATÁRIO obter as licenças e ' +
            'autorizações necessárias à sua atividade.',
      ],
    },
    {
      title: 'DO PRAZO',
      paragraphs: [
        `A locação tem prazo de ${months(data.termMonths)}, com início em ` +
          `${formatDateLong(data.startDate)}. Durante esse prazo, o LOCADOR não poderá reaver o ` +
          'imóvel, salvo nos casos previstos em lei (art. 4º).',
        'Findo o prazo, se o LOCATÁRIO permanecer no imóvel sem oposição do LOCADOR, a locação ' +
          `prorroga-se por prazo indeterminado, nas condições previstas na ${LAW}.`,
      ],
    },
    {
      title: 'DO ALUGUEL E DO PAGAMENTO',
      paragraphs: [
        `O aluguel mensal é de ${formatBrl(data.rentAmount)} (${amountInWords(data.rentAmount)}), ` +
          `a ser pago ${due}, pelo meio ` +
          'indicado pelo LOCADOR, que fornecerá recibo discriminado dos valores pagos (art. 22, VI).',
        'O atraso no pagamento sujeita o LOCATÁRIO a multa de 10% (dez por cento) sobre o valor ' +
          'devido, juros de mora de 1% (um por cento) ao mês e correção monetária pelo índice de ' +
          'reajuste deste contrato.',
      ],
    },
    {
      title: 'DO REAJUSTE',
      paragraphs: [
        'O aluguel será reajustado a cada 12 (doze) meses, contados do início da locação, pela ' +
          `variação acumulada no período do ${INDEX_NAMES[data.adjustmentIndex]}. Se esse índice ` +
          'deixar de existir, será usado o índice oficial que o substituir.',
      ],
    },
    {
      title: 'DOS ENCARGOS',
      paragraphs: [
        'Além do aluguel, cabem ao LOCATÁRIO, durante a locação: as despesas de consumo de água, ' +
          'esgoto, energia elétrica e gás; as despesas ordinárias de condomínio, se houver ' +
          '(art. 23, XII); e os impostos e taxas que incidam sobre o imóvel, como o IPTU, cujo ' +
          'pagamento fica transferido ao LOCATÁRIO por esta cláusula (art. 22, VIII).',
        'Cabem ao LOCADOR as despesas extraordinárias de condomínio (art. 22, X).',
      ],
    },
    {
      title: 'DO USO E DA CONSERVAÇÃO',
      paragraphs: [
        'O LOCATÁRIO recebe o imóvel em condições de uso, conforme vistoria feita pelas partes, e ' +
          'se obriga a conservá-lo e a devolvê-lo, ao fim da locação, no estado em que o recebeu, ' +
          'salvo as deteriorações decorrentes do uso normal (art. 23, III).',
        'O LOCATÁRIO deve reparar os danos que causar ao imóvel, avisar o LOCADOR dos danos e ' +
          'defeitos cuja reparação caiba a este e permitir a vistoria do imóvel, em dia e hora ' +
          'combinados previamente (art. 23, IV, V e IX).',
        'É proibido sublocar, ceder ou emprestar o imóvel, no todo ou em parte, sem o ' +
          'consentimento prévio e por escrito do LOCADOR (art. 13).',
      ],
    },
    {
      title: 'DAS BENFEITORIAS',
      paragraphs: [
        'Nenhuma obra ou modificação poderá ser feita no imóvel sem autorização prévia e por ' +
          'escrito do LOCADOR (art. 23, VI), salvo os reparos urgentes.',
        'As benfeitorias necessárias, ainda que não autorizadas, e as úteis, desde que autorizadas, ' +
          'serão indenizadas e permitem a retenção do imóvel até a indenização (art. 35). As ' +
          'benfeitorias voluptuárias não serão indenizadas e poderão ser retiradas pelo LOCATÁRIO ' +
          'ao fim da locação, desde que a retirada não afete a estrutura e a substância do imóvel ' +
          '(art. 36).',
      ],
    },
    { title: 'DA GARANTIA', paragraphs: guaranteeParagraphs(data) },
    {
      title: 'DA RESCISÃO E DA MULTA',
      paragraphs: [
        earlyReturnParagraph(data.penaltyRents),
        'A infração de obrigação legal ou contratual e a falta de pagamento do aluguel e dos ' +
          'encargos permitem a rescisão da locação (art. 9º, II e III).',
      ],
    },
    {
      title: 'DO FORO',
      paragraphs: [
        'Fica eleito o foro da comarca onde está situado o imóvel para resolver as questões ' +
          'decorrentes deste contrato (art. 58, II).',
      ],
    },
  ];
}

function signatures(data: ContratoDeAluguelData): Signatory[] {
  const guarantor: Signatory[] =
    data.guarantee === 'fiador'
      ? [
          { name: 'FIADOR', detail: 'Nome e CPF:' },
          { name: 'CÔNJUGE DO FIADOR, SE HOUVER', detail: 'Nome e CPF:' },
        ]
      : [];
  return [
    {
      name: partyName(data.landlordName),
      detail: `LOCADOR - ${formatCpfOrCnpj(data.landlordDocument)}`,
    },
    {
      name: partyName(data.tenantName),
      detail: `LOCATÁRIO - ${formatCpfOrCnpj(data.tenantDocument)}`,
    },
    ...guarantor,
    ...WITNESSES,
  ];
}

/** O texto do contrato (como sai no PDF final), separado do desenho para ser fácil de ler e testar. */
export function contratoDeAluguelText(data: ContratoDeAluguelData): ContractText {
  const residential = data.purpose === 'residencial';
  return {
    title: `CONTRATO DE LOCAÇÃO DE IMÓVEL ${residential ? 'RESIDENCIAL' : 'COMERCIAL'}`,
    parties: [
      {
        label: 'LOCADOR',
        qualification: qualification(
          data.landlordName,
          data.landlordDocument,
          data.landlordAddress,
        ),
      },
      { label: 'LOCATÁRIO', qualification: qualification(data.tenantName, data.tenantDocument) },
    ],
    intro:
      'As partes acima, doravante chamadas LOCADOR e LOCATÁRIO, celebram este contrato de ' +
      `locação, que se rege pela ${LAW} (Lei do Inquilinato), à qual se referem os artigos ` +
      'citados sem outra indicação, e pelas cláusulas seguintes.',
    clauses: clauses(data),
    closing: CLOSING,
    place: `${midSentence(data.city)}, ${formatDateLong(data.signDate)}.`,
    signatures: signatures(data),
  };
}

export async function render(
  data: ContratoDeAluguelData,
  options: RenderOptions,
): Promise<Uint8Array> {
  return renderContract(contratoDeAluguelText(data), meta.name, options);
}
