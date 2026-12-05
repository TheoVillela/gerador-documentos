/**
 * `SITE_URL`: origem do site, usada para montar o link do pedido no e-mail.
 * Fora da máquina local, só https: o link leva o token do pedido, e em http qualquer um no
 * caminho (Wi-Fi público, proxy) leria o token.
 */
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A origem normalizada (sem barra final) ou `null` se inválida. */
export function parseSiteUrl(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // Só a origem: caminho, query, fragmento ou credenciais indicam valor errado.
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && LOCAL_HOSTNAMES.has(url.hostname)) return url.origin;
  return null;
}
