/**
 * Registro do texto de SEO de cada documento (src/templates/<id>/page.ts).
 * Documento novo = uma linha aqui também: o build quebra se um documento do registro
 * (index.ts) ficar sem página ou se sobrar página sem documento (`documentPaths`).
 */
import { page as contratoDeAluguel } from './contrato-de-aluguel/page';
import { page as declaracaoDeResidencia } from './declaracao-de-residencia/page';
import { page as prestacaoDeServicos } from './prestacao-de-servicos/page';
import { page as recibo } from './recibo/page';

/**
 * Texto de SEO de um documento (src/templates/<id>/page.ts). Só apresentação: não entra
 * no schema nem no PDF, por isso não muda o `TemplateMeta` nem a versão do documento.
 * Mora aqui (e não em src/components) para os templates não dependerem das páginas.
 * Regra do texto: só afirmar o que o documento gerado traz de fato (conferir no render.ts).
 */
export interface DocumentPageContent {
  /** Id do documento no registro de templates. */
  templateId: string;
  /** Um parágrafo curto logo abaixo de "Sobre o modelo de ...". */
  intro: string;
  /** "Para que serve": parágrafos. */
  purpose: readonly string[];
  /** "Quando usar": itens de lista. */
  whenToUse: readonly string[];
  /** "O que você vai precisar": o que ter em mãos antes de preencher. */
  youWillNeed: readonly string[];
  /** Perguntas frequentes (de 3 a 5). */
  faq: readonly { question: string; answer: string }[];
}

export const FAQ_MIN = 3;
export const FAQ_MAX = 5;

export const pageContents: readonly DocumentPageContent[] = [
  recibo,
  contratoDeAluguel,
  declaracaoDeResidencia,
  prestacaoDeServicos,
];
