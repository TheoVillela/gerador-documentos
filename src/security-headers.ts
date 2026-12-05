/**
 * Cabeçalhos de segurança comuns a toda resposta do site. Um lugar só para os valores; o
 * `public/_headers` repete os mesmos textos (o teste `security-headers.test.ts` confere).
 *
 * Quem aplica o quê:
 * - páginas e arquivos estáticos (todas as páginas são `prerender`): `public/_headers`;
 * - `/api/*`: o Hono (`secureHeaders` + o middleware de `src/api/app.ts`);
 * - o resto que chega ao Worker (404 do Astro, página renderizada no servidor):
 *   `withPageSecurityHeaders` no `src/worker.ts`. O `_headers` não vale para resposta
 *   gerada pelo Worker.
 */

/**
 * Um ano, com subdomínios. Sem `preload` por enquanto: entrar na lista de preload dos
 * navegadores é quase irreversível (sair leva meses) e trava o domínio inteiro em HTTPS para
 * sempre. Decidir quando o domínio de produção existir e todos os subdomínios tiverem HTTPS.
 */
export const STRICT_TRANSPORT_SECURITY = 'max-age=31536000; includeSubDomains';

/**
 * Desliga recursos que o site nunca usa (nem as páginas, nem o widget do Turnstile). Ficam de
 * fora de propósito: `clipboard-write` (botão "Copiar" do Pix), `fullscreen` (prévia do PDF) e
 * os `private-state-token-*` (o Turnstile pode usá-los para desafiar menos).
 */
export const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'autoplay=()',
  'browsing-topics=()',
  'camera=()',
  'display-capture=()',
  'geolocation=()',
  'gyroscope=()',
  'hid=()',
  'magnetometer=()',
  'microphone=()',
  'midi=()',
  'payment=()',
  'serial=()',
  'usb=()',
].join(', ');

/**
 * O que o `<meta>` de CSP das páginas não consegue fazer (`frame-ancestors`, `base-uri` e
 * `form-action` em cabeçalho). O navegador aplica as duas políticas juntas.
 */
export const PAGE_CSP = "frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

/** Exatamente o que o `public/_headers` põe em `/*`. */
export const PAGE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': PAGE_CSP,
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Strict-Transport-Security': STRICT_TRANSPORT_SECURITY,
  'Permissions-Policy': PERMISSIONS_POLICY,
};

/**
 * Respostas da API (JSON): nada carrega a partir delas e nenhum site as põe num iframe.
 * As rotas de PDF trocam por `PDF_CSP` (o middleware da API não sobrescreve).
 */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/**
 * PDF (prévia e download): se um dia for aberto direto por URL, o visualizador do navegador
 * roda sem scripts, sem formulários e sem origem (o PDF não fala com a nossa API).
 */
export const PDF_CSP = 'sandbox';

/**
 * Cópia da resposta com os cabeçalhos de página que faltarem. Nunca sobrescreve: se a
 * resposta já trouxe um (ex.: uma CSP própria), o dela vale.
 * Sempre copia: a resposta que chega pode ter cabeçalhos imutáveis.
 */
export function withPageSecurityHeaders(response: Response): Response {
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(PAGE_SECURITY_HEADERS)) {
    if (!copy.headers.has(name)) copy.headers.set(name, value);
  }
  return copy;
}
