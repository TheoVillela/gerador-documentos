import type { DocumentPageContent } from '../pages';
import { meta } from './meta';

/** Texto da página /declaracao-de-residencia. Conferido contra o render.ts: só afirma o que o PDF traz. */
export const page: DocumentPageContent = {
  templateId: meta.id,
  intro:
    'Este modelo gera uma declaração de residência em PDF, em que a própria pessoa declara, com ' +
    'nome e CPF, o endereço onde mora. O texto cita a Lei nº 7.115/1983 e a responsabilidade de ' +
    'quem declara.',
  purpose: [
    'A declaração de residência serve para informar o seu endereço quando você não tem uma conta ' +
      'ou outro comprovante no seu nome, por exemplo quando mora com a família ou divide o imóvel.',
    'Quem declara assina e responde pelo que escreveu: o texto avisa que a declaração se presume ' +
      'verdadeira e que uma declaração falsa tem consequências civis, administrativas e criminais.',
  ],
  whenToUse: [
    'Abrir conta em banco ou fazer um cadastro que pede comprovante de endereço.',
    'Fazer matrícula em escola ou cadastro em posto de saúde.',
    'Quando as contas da casa estão no nome de outra pessoa.',
  ],
  youWillNeed: [
    'Seu nome completo e o seu CPF.',
    'O endereço onde você mora (rua, número, complemento, bairro, cidade e UF) e o CEP.',
    'A finalidade, se quiser (ex.: abertura de conta bancária). Sem ela, o texto diz "para os ' +
      'devidos fins".',
    'A cidade e a data da declaração.',
  ],
  faq: [
    {
      question: 'Quem assina a declaração?',
      answer:
        'A própria pessoa que mora no endereço. O PDF sai com a linha de assinatura, com o nome e o ' +
        'CPF embaixo. Imprima e assine à mão.',
    },
    {
      question: 'Serve para declarar que outra pessoa mora na minha casa?',
      answer:
        'Não. Neste modelo, quem declara é o próprio morador, sobre o endereço dele. A declaração ' +
        'feita pelo dono do imóvel ou pelo titular da conta sobre outra pessoa é um documento ' +
        'diferente.',
    },
    {
      question: 'Preciso informar a finalidade?',
      answer:
        'Não, ela é opcional. Se você preencher, o texto diz "para fins de" seguido do que você ' +
        'escreveu; se deixar em branco, diz "para os devidos fins".',
    },
    {
      question: 'Todo lugar aceita a declaração?',
      answer:
        'Depende de quem pede. Há instituições que aceitam a declaração e outras que pedem também ' +
        'uma conta no nome do titular do imóvel ou um formulário próprio. Confira antes com quem vai ' +
        'receber o documento.',
    },
    {
      question: 'O que aparece na prévia?',
      answer:
        "A prévia mostra, com marca d'água, o título, o local e a data. O texto da declaração e a " +
        'assinatura ficam ocultos até o pagamento, porque são o documento inteiro. Antes de pagar, ' +
        'você confere os dados digitados na tela do pedido.',
    },
  ],
};
