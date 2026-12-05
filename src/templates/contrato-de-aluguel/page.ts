import type { DocumentPageContent } from '../pages';
import { meta } from './meta';

/** Texto da página /contrato-de-aluguel. Conferido contra o render.ts: só afirma o que o PDF traz. */
export const page: DocumentPageContent = {
  templateId: meta.id,
  intro:
    'Este modelo gera um contrato de locação de imóvel residencial ou comercial em PDF, com base ' +
    'na Lei do Inquilinato (Lei nº 8.245/1991). Você escolhe o prazo, o valor, o índice de ' +
    'reajuste, a garantia e a multa, e o contrato sai com as cláusulas preenchidas.',
  purpose: [
    'O contrato de aluguel registra o que locador e locatário combinaram: qual imóvel, por quanto ' +
      'tempo, quanto se paga e em que dia, como o valor é reajustado e o que acontece se alguém ' +
      'sair antes ou deixar de pagar.',
    'O modelo também traz cláusulas sobre as contas do imóvel (água, luz, gás, condomínio e IPTU), ' +
      'a conservação, as obras e benfeitorias, a proibição de sublocar sem autorização do locador e ' +
      'o foro da comarca do imóvel.',
  ],
  whenToUse: [
    'Alugar uma casa ou apartamento para moradia.',
    'Alugar uma sala, loja ou outro imóvel para uso comercial.',
    'Alugar direto com o dono, sem imobiliária.',
    'Pôr por escrito um aluguel que hoje é só de boca.',
  ],
  youWillNeed: [
    'Nome, CPF ou CNPJ e endereço do locador (dono do imóvel).',
    'Nome e CPF ou CNPJ do locatário (inquilino).',
    'Endereço completo e CEP do imóvel alugado, e a finalidade: residencial ou comercial.',
    'Prazo em meses, data de início, valor do aluguel e dia do vencimento.',
    'O índice de reajuste (IGP-M, IPCA ou INPC), a garantia e a multa por devolução antecipada ' +
      '(de 0 a 3 aluguéis).',
    'A cidade e a data da assinatura.',
  ],
  faq: [
    {
      question: 'Quais garantias o modelo aceita?',
      answer:
        'Caução em dinheiro (de 1 a 3 aluguéis), fiador, seguro-fiança ou sem garantia. Sem ' +
        'garantia, o contrato prevê o aluguel pago adiantado, no mês que começa, como a Lei do ' +
        'Inquilinato permite.',
    },
    {
      question: 'Como fica o fiador?',
      answer:
        'O site não pede os dados do fiador. O contrato sai com linhas em branco para o nome, o CPF ' +
        'e o endereço dele, preenchidas à mão, e com espaço para a assinatura do fiador e do ' +
        'cônjuge, se houver.',
    },
    {
      question: 'Posso usar para imóvel comercial?',
      answer:
        'Pode. Com a finalidade comercial, o contrato prevê uso não residencial e deixa com o ' +
        'locatário as licenças e autorizações que a atividade dele exigir.',
    },
    {
      question: 'E as testemunhas?',
      answer:
        'O contrato sai com espaço para duas testemunhas, que escrevem o nome e o CPF à mão e ' +
        'assinam junto com as partes. O texto prevê a assinatura em duas vias.',
    },
    {
      question: 'O que aparece na prévia?',
      answer:
        "A prévia mostra, com marca d'água, as partes, a primeira cláusula (o imóvel) e o local e " +
        'a data. As demais cláusulas e as assinaturas ficam ocultas até o pagamento.',
    },
  ],
};
