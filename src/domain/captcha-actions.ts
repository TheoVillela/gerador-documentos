/**
 * Ações do Turnstile. O widget da página declara a ação e o servidor confere a
 * mesma: um token resolvido em outro formulário não serve aqui.
 * Arquivo à parte (sem dependências) porque o navegador também importa.
 */
export const CAPTCHA_ACTIONS = {
  createOrder: 'create_order',
  checkout: 'checkout',
} as const;
