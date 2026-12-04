/**
 * Carrega o Turnstile (anti-bot da Cloudflare) sob demanda: nas páginas de documento
 * (criação do pedido) e no /pedido (checkout, só quando a pessoa clica em "Pagar com Pix").
 * Render explícito: a ilha decide quando e onde o widget aparece e guarda o id dele
 * para resetar depois de um envio (o token é de uso único).
 * Docs: https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
 */

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export interface TurnstileRenderOptions {
  sitekey: string;
  action: string;
  language?: string;
  size?: 'normal' | 'flexible' | 'compact';
  theme?: 'light' | 'dark' | 'auto';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
}

export interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | undefined;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error('turnstile_unavailable'));
    };
    script.onerror = () => {
      loading = null; // permite tentar de novo (ex.: rede voltou)
      reject(new Error('turnstile_unavailable'));
    };
    document.head.appendChild(script);
  });
  return loading;
}
