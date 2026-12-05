/**
 * Prazo dos testes que geram muitos PDFs (todas as combinações, prévias byte a byte...).
 * Sozinhos levam poucos segundos, mas com a suíte inteira em paralelo a CPU é disputada e
 * os 5 s padrão do Vitest estouram sem que nada esteja errado. Aplicado por `describe`
 * (só onde há geração de PDF), nunca como timeout global: teste lento por bug continua
 * aparecendo no resto da suíte.
 */
export const PDF_TEST_TIMEOUT_MS = 30_000;
