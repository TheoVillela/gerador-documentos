/**
 * Registro dos documentos disponíveis.
 * Documento novo = uma pasta em src/templates/<id> (meta, schema, render e page.ts, o texto
 * da página de SEO) + uma linha nesta lista + uma linha em src/templates/pages.ts.
 * Versão nova de um documento: mantenha a anterior na lista (pedidos antigos
 * continuam gerando o PDF com a versão que compraram).
 */
import { contratoDeAluguel } from './contrato-de-aluguel';
import { declaracaoDeResidencia } from './declaracao-de-residencia';
import { prestacaoDeServicos } from './prestacao-de-servicos';
import { recibo } from './recibo';
import { createRegistry } from './registry';

export const templates = createRegistry([
  recibo,
  contratoDeAluguel,
  declaracaoDeResidencia,
  prestacaoDeServicos,
]);
