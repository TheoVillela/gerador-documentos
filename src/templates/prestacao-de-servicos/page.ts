import type { DocumentPageContent } from '../pages';
import { meta } from './meta';

/** Texto da página /prestacao-de-servicos. Conferido contra o render.ts: só afirma o que o PDF traz. */
export const page: DocumentPageContent = {
  templateId: meta.id,
  intro:
    'Este modelo gera um contrato de prestação de serviços em PDF, com base no Código Civil ' +
    '(arts. 593 a 609). Serve para pessoa física ou empresa, dos dois lados, e traz o serviço, o ' +
    'prazo, o valor, o vencimento ou as condições de pagamento, as obrigações de cada parte e a ' +
    'rescisão.',
  purpose: [
    'O contrato deixa por escrito o que será feito, por quanto tempo, quanto custa e quando se ' +
      'paga. Assim, as duas partes sabem o que esperar e têm um registro do que combinaram.',
    'O modelo também diz que o serviço é prestado com autonomia, sem vínculo de emprego, prevê ' +
      'aviso de 30 dias para encerrar antes do prazo e elege como foro a cidade da assinatura.',
  ],
  whenToUse: [
    'Contratar ou prestar um serviço como autônomo ou empresa: reforma, design, consultoria, aulas ' +
      'ou manutenção.',
    'Serviço contínuo, com pagamento mensal.',
    'Projeto com valor fechado, pago de uma vez ou por etapa concluída.',
  ],
  youWillNeed: [
    'Nome ou razão social e CPF ou CNPJ de quem contrata e de quem presta o serviço.',
    'A descrição do serviço, com entregas e prazos, se houver (até 20 linhas).',
    'O prazo do contrato em meses (até 48) e a data de início.',
    'A forma de pagamento e o valor: parcela única com data, valor mensal com o dia do ' +
      'vencimento, ou por etapa com as condições de cada uma.',
    'A cidade e a data da assinatura.',
  ],
  faq: [
    {
      question: 'Quais formas de pagamento o modelo aceita?',
      answer:
        'Três: valor total em parcela única, com data de vencimento; valor mensal, com o dia do ' +
        'vencimento; ou valor total pago por etapa concluída, com as condições que você descrever. ' +
        'O valor sai em número e por extenso.',
    },
    {
      question: 'Por que o prazo vai só até 48 meses?',
      answer:
        'Porque o Código Civil limita a prestação de serviço a 4 anos por contrato (art. 598). ' +
        'Depois disso, as partes podem combinar um novo contrato.',
    },
    {
      question: 'O contrato evita vínculo de emprego?',
      answer:
        'O texto diz que o serviço é prestado com autonomia, sem subordinação e sem vínculo ' +
        'empregatício. Mas o que conta é como o trabalho acontece na prática: se houver ' +
        'subordinação e rotina de empregado, o contrato escrito não muda isso.',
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
        "A prévia mostra, com marca d'água, as partes, a primeira cláusula (a descrição do " +
        'serviço) e o local e a data. As demais cláusulas e as assinaturas ficam ocultas até o ' +
        'pagamento.',
    },
  ],
};
