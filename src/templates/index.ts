/**
 * Registro dos documentos disponíveis.
 * Documento novo = uma pasta em src/templates/<id> + uma linha nesta lista.
 * Versão nova de um documento: mantenha a anterior na lista (pedidos antigos
 * continuam gerando o PDF com a versão que compraram).
 */
import { recibo } from './recibo';
import { createRegistry } from './registry';

export const templates = createRegistry([recibo]);
