/**
 * Partes puras da entrega na página /pedido (testáveis sem DOM): nome do arquivo, prazo
 * do download, mensagens de erro e regra de quando consultar o status.
 */

/** De quanto em quanto tempo a tela pergunta se o PDF ficou pronto. */
export const DELIVERY_POLL_INTERVAL_MS = 3_000;
/**
 * Teto de consultas (~30 s). A entrega leva milissegundos; se não ficou pronta até lá, a
 * tela continua em "Preparando" e mostra o botão "Baixar PDF" (o download gera se faltar).
 */
export const MAX_DELIVERY_POLLS = 10;

/** Falhas seguidas no download até a tela desistir do "tente de novo" e indicar o suporte. */
export const MAX_DOWNLOAD_FAILURES = 3;

/**
 * Contato do suporte. Placeholder visível de propósito, o mesmo das páginas legais: precisa
 * ser preenchido antes do lançamento (#21).
 */
export const SUPPORT_CONTACT = '[E-MAIL DE CONTATO]';

export const SUPPORT_MESSAGE = `Não conseguimos gerar o seu documento. O seu pagamento está registrado: escreva para ${SUPPORT_CONTACT} e nós resolvemos.`;

const SAFE_FILENAME = /^[a-z0-9-]{1,64}\.pdf$/;

/**
 * Nome do arquivo a partir do `Content-Disposition` da API. Só aceita o formato que a
 * API manda (`<documento>.pdf`); qualquer outra coisa vira `documento.pdf`.
 */
export function filenameFromDisposition(header: string | null): string {
  const match = /filename="([^"]*)"/.exec(header ?? '');
  const name = match?.[1] ?? '';
  return SAFE_FILENAME.test(name) ? name : 'documento.pdf';
}

/** "03/01/2027 às 15:00" no fuso do aparelho. */
export function formatDateTime(date: Date): string {
  const day = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
  const time = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(
    date,
  );
  return `${day} às ${time}`;
}

/** Texto do prazo do download, com a data real do pedido (não um "30 dias" genérico). */
export function availableUntilText(expiresAt: Date | null): string {
  if (!expiresAt) return 'O download fica disponível por 30 dias depois do pagamento.';
  return `Disponível para download até ${formatDateTime(expiresAt)}. Depois disso, o documento e os seus dados são apagados.`;
}

/**
 * Aviso das telas "Preparando" e "pronto". Não afirma que o e-mail saiu (a tela não sabe):
 * cita o endereço só quando esta aba o conhece (digitado no checkout desta sessão). Aberto
 * pelo link do e-mail, o endereço não é mostrado. Nos dois casos, pede para baixar agora: o
 * token só vive nesta aba.
 */
export function emailNoticeText(email: string | null): string {
  if (email) {
    return `Também mandamos este link para ${email}. Baixe o PDF agora: se o e-mail não chegar (confira o spam), fechar esta aba encerra o acesso.`;
  }
  return 'Baixe o PDF agora e guarde o arquivo: fechar esta aba encerra o acesso por aqui.';
}

/** O que a tela faz com uma resposta de erro do download. */
export type DownloadFailure =
  { kind: 'not_found' } | { kind: 'retry'; message: string } | { kind: 'support'; message: string };

/**
 * `status` null = rede caiu. `code` = o `error` do corpo. `failures` = falhas seguidas,
 * contando esta. `delivery_failed` (a geração falhou: tentar de novo não adianta) ou
 * falhas demais seguidas → suporte.
 */
export function downloadFailure(
  status: number | null,
  code: unknown = null,
  failures = 1,
): DownloadFailure {
  if (status === 404) return { kind: 'not_found' };
  if (code === 'delivery_failed' || failures >= MAX_DOWNLOAD_FAILURES) {
    return { kind: 'support', message: SUPPORT_MESSAGE };
  }
  if (status === 503) {
    return {
      kind: 'retry',
      message: 'Ainda estamos preparando o seu documento. Tente de novo em alguns segundos.',
    };
  }
  if (status === null) {
    return {
      kind: 'retry',
      message: 'Não conseguimos baixar agora. Confira sua conexão e tente de novo.',
    };
  }
  return { kind: 'retry', message: 'Algo deu errado ao baixar. Tente de novo em instantes.' };
}

/** Continua esperando o PDF ficar pronto? */
export function shouldKeepWaitingForDelivery(polls: number): boolean {
  return polls < MAX_DELIVERY_POLLS;
}
