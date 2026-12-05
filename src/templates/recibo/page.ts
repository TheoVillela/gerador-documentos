import type { DocumentPageContent } from '../pages';
import { meta } from './meta';

/** Texto da página /recibo. Conferido contra o render.ts: só afirma o que o PDF traz. */
export const page: DocumentPageContent = {
  templateId: meta.id,
  intro:
    'Este modelo gera um recibo de pagamento em PDF, com o valor em número e por extenso, quem ' +
    'pagou, quem recebeu, o motivo e a forma de pagamento. Você preenche aqui, confere a prévia e, ' +
    'depois do Pix, baixa o arquivo pronto para imprimir e assinar.',
  purpose: [
    'O recibo registra que um valor foi pago e recebido. Quem recebe assina e entrega a quem ' +
      'pagou, que guarda o papel como registro do pagamento.',
    'O texto traz a declaração de quitação do valor, a cidade e a data, e a linha de assinatura ' +
      'com o nome e o CPF ou CNPJ de quem recebeu. Se quem recebe tem CNPJ, o texto fala no ' +
      'plural ("Recebemos"), como empresa.',
  ],
  whenToUse: [
    'Pagamento de aluguel, mês a mês.',
    'Serviço feito por autônomo, como reforma, aula ou conserto.',
    'Venda de um bem entre pessoas, como um móvel ou um eletrônico usado.',
    'Sinal ou adiantamento combinado entre as partes.',
  ],
  youWillNeed: [
    'Nome de quem pagou e, se quiser, o CPF ou CNPJ (é opcional).',
    'Nome e CPF ou CNPJ de quem recebeu: vão embaixo da assinatura.',
    'O valor e o motivo do pagamento (ex.: aluguel de dezembro do imóvel da Rua das Flores, 123).',
    'A forma de pagamento: Pix, dinheiro, transferência bancária, cartão, boleto ou cheque.',
    'A cidade e a data do recibo.',
  ],
  faq: [
    {
      question: 'Preciso escrever o valor por extenso?',
      answer:
        'Não. Você digita o valor em reais e o documento escreve por extenso sozinho. O formulário ' +
        'mostra, abaixo do campo do valor, como o extenso vai sair.',
    },
    {
      question: 'O recibo precisa ser assinado?',
      answer:
        'Sim. O PDF sai com a linha de assinatura de quem recebeu, com o nome e o CPF ou CNPJ ' +
        'embaixo. Imprima, assine à mão e entregue a quem pagou.',
    },
    {
      question: 'Posso fazer o recibo antes de receber o pagamento?',
      answer:
        'Pode. A data do recibo é livre, então dá para preparar o recibo do aluguel antes do ' +
        'vencimento. Só entregue o recibo assinado depois de receber, porque ele declara que o ' +
        'valor foi pago.',
    },
    {
      question: 'O que aparece na prévia?',
      answer:
        "A prévia mostra o recibo com marca d'água. A declaração de quitação e a assinatura ficam " +
        'ocultas até o pagamento; o resto você confere antes de pagar.',
    },
    {
      question: 'Este recibo serve para qualquer situação?',
      answer:
        'É um modelo de recibo simples, para os usos mais comuns. Casos com regras próprias, como ' +
        'um recibo exigido por um órgão público ou com formato definido em contrato, podem pedir ' +
        'outro documento.',
    },
  ],
};
