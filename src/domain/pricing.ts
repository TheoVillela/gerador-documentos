/**
 * Preço único: todo documento custa o mesmo. Cada `meta.ts` aponta para cá, então
 * mudar o preço é mudar uma linha. O pedido grava o `price_cents` na criação, então
 * pedidos antigos mantêm o valor que a pessoa viu.
 */
export const DOCUMENT_PRICE_CENTS = 199;
