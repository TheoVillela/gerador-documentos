/**
 * Composition root: o ÚNICO lugar que sabe quais implementações concretas
 * (D1, R2, Turnstile, Mercado Pago, relógio do sistema) atendem às portas do domínio.
 * As rotas recebem `Deps` prontas; os testes passam fakes no lugar.
 */
import type {
  CaptchaVerifier,
  Clock,
  FileStorage,
  Mailer,
  OrderRepository,
  PaymentRepository,
} from '../domain/ports';
import type { PaymentProvider } from '../domain/payments/provider';
import type { TemplateCatalog } from '../domain/templates';
import type { AlertStuckDeliveriesDeps } from '../domain/use-cases/alert-stuck-deliveries';
import type { PurgeExpiredOrdersDeps } from '../domain/use-cases/purge-expired-orders';
import { CloudflareRateLimiter } from '../infra/cloudflare-rate-limiter';
import { createDb } from '../infra/d1/db';
import { D1OrderRepository } from '../infra/d1/order-repository';
import { D1PaymentRepository } from '../infra/d1/payment-repository';
import { ResendMailer } from '../infra/email/resend';
import { parseEnvironment } from '../infra/environment';
import { MercadoPagoProvider } from '../infra/payments/mercadopago';
import { R2FileStorage } from '../infra/r2-file-storage';
import { parseSiteUrl } from '../infra/site-url';
import { systemClock } from '../infra/system-clock';
import { parseAllowedHostnames, TurnstileVerifier } from '../infra/turnstile';
import { templates } from '../templates';
import type { RateLimiters } from './rate-limit';

/** Uma checagem de saúde: resolve se o componente responde, rejeita se não. */
export type HealthCheck = () => Promise<void>;

/**
 * Envio do link do pedido por e-mail. Desligado não é erro de requisição: o webhook e o
 * download seguem iguais, e o motivo vai para o log `email.skipped` a cada envio pulado.
 * - `api_key_missing`: sem `RESEND_API_KEY` (normal no dev; staging/produção exigem a chave).
 * - `site_url_invalid`: `SITE_URL` vazia, sem https fora de localhost, ou com caminho.
 * - `sender_missing`: `EMAIL_FROM` vazio.
 */
export type EmailConfig =
  | { enabled: true; mailer: Mailer; siteUrl: string }
  | { enabled: false; reason: 'api_key_missing' | 'site_url_invalid' | 'sender_missing' };

export interface Deps {
  orders: OrderRepository;
  payments: PaymentRepository;
  paymentProvider: PaymentProvider;
  files: FileStorage;
  clock: Clock;
  captcha: CaptchaVerifier;
  templates: TemplateCatalog;
  email: EmailConfig;
  /** Um limitador por nome de `RATE_LIMITS` (ver src/api/rate-limit.ts). */
  rateLimiters: RateLimiters;
  healthChecks: Readonly<Record<string, HealthCheck>>;
}

export type BuildDeps = (env: Env) => Deps;

export const buildDeps: BuildDeps = (env) => {
  const db = createDb(env.DB);
  // Ausente ou desconhecido = produção: as travas de credencial de teste ficam ligadas.
  const environment = parseEnvironment(env.ENVIRONMENT);
  return {
    orders: new D1OrderRepository(db),
    payments: new D1PaymentRepository(db),
    // Sem o segredo, só o checkout falha (500 + log), na primeira chamada ao gateway.
    // Sem o segredo do webhook, só o webhook recusa tudo (401 + log warn).
    paymentProvider: new MercadoPagoProvider({
      accessToken: env.MERCADOPAGO_ACCESS_TOKEN,
      environment,
      webhookSecret: env.MERCADOPAGO_WEBHOOK_SECRET,
      // Só no staging (sandbox); em produção, definida vira erro no checkout.
      testPayerFirstName: env.MERCADOPAGO_TEST_PAYER_FIRST_NAME,
      now: () => systemClock.now(),
    }),
    files: new R2FileStorage(env.FILES),
    clock: systemClock,
    captcha: new TurnstileVerifier({
      secretKey: env.TURNSTILE_SECRET_KEY,
      allowedHostnames: parseAllowedHostnames(env.TURNSTILE_ALLOWED_HOSTNAMES),
      environment,
    }),
    templates,
    email: buildEmailConfig(env),
    rateLimiters: buildRateLimiters(env),
    // Só operações constantes e sem dados de usuário: a mensagem de erro não pode
    // carregar nada pessoal. `head` é operação classe B do R2 (barata) e não lista chaves.
    healthChecks: {
      db: async () => {
        await env.DB.prepare('SELECT 1').first();
      },
      files: async () => {
        await env.FILES.head('health-probe');
      },
    },
  };
};

/** Um limitador por binding `RATE_LIMIT_*` do wrangler.jsonc. */
function buildRateLimiters(env: Env): RateLimiters {
  return {
    create_order_ip: new CloudflareRateLimiter(env.RATE_LIMIT_CREATE_ORDER_IP),
    order_read_token: new CloudflareRateLimiter(env.RATE_LIMIT_ORDER_READ_TOKEN),
    order_read_ip: new CloudflareRateLimiter(env.RATE_LIMIT_ORDER_READ_IP),
    order_pdf_token: new CloudflareRateLimiter(env.RATE_LIMIT_ORDER_PDF_TOKEN),
    order_pdf_ip: new CloudflareRateLimiter(env.RATE_LIMIT_ORDER_PDF_IP),
    checkout_token: new CloudflareRateLimiter(env.RATE_LIMIT_CHECKOUT_TOKEN),
    checkout_ip: new CloudflareRateLimiter(env.RATE_LIMIT_CHECKOUT_IP),
    webhook_ip: new CloudflareRateLimiter(env.RATE_LIMIT_WEBHOOK_IP),
    health_ip: new CloudflareRateLimiter(env.RATE_LIMIT_HEALTH_IP),
  };
}

/**
 * Valida a configuração do e-mail ao montar as deps. Não lança: um `SITE_URL` errado não pode
 * derrubar o site inteiro (nem o /api/health), só desligar o e-mail, com log a cada envio.
 */
export function buildEmailConfig(
  // `string`, não `Env`: o `wrangler types` tipa as vars como o literal do wrangler.jsonc.
  env: { RESEND_API_KEY?: string; SITE_URL?: string; EMAIL_FROM?: string },
): EmailConfig {
  // A chave primeiro: no dev sem chave, o motivo é esse (warn), não a falta do SITE_URL.
  if (!env.RESEND_API_KEY) return { enabled: false, reason: 'api_key_missing' };
  const siteUrl = parseSiteUrl(env.SITE_URL);
  if (!siteUrl) return { enabled: false, reason: 'site_url_invalid' };
  if (!env.EMAIL_FROM) return { enabled: false, reason: 'sender_missing' };
  return {
    enabled: true,
    mailer: new ResendMailer({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }),
    siteUrl,
  };
}

/**
 * Só o que o cron de limpeza usa (banco, storage, relógio): o `scheduled()` não monta
 * captcha, templates nem health checks que nunca chamaria.
 */
export function buildPurgeDeps(env: Env): PurgeExpiredOrdersDeps {
  return {
    orders: new D1OrderRepository(createDb(env.DB)),
    files: new R2FileStorage(env.FILES),
    clock: systemClock,
  };
}

/**
 * O que o alerta de entrega parada usa (cron de 5 em 5 min): pagamentos, relógio e, se
 * configurado, o e-mail do dono. Sem destino válido o alerta fica só no log.
 */
export function buildAlertDeps(env: Env): AlertStuckDeliveriesDeps {
  return {
    payments: new D1PaymentRepository(createDb(env.DB)),
    clock: systemClock,
    alert: buildAlertTarget({
      RESEND_API_KEY: env.RESEND_API_KEY,
      EMAIL_FROM: env.EMAIL_FROM,
      // Segredo opcional (fora do `secrets.required`: o deploy não depende dele), por isso
      // não aparece no tipo gerado do Env. É o e-mail do dono: não vai para o git.
      ALERT_EMAIL_TO: readOptionalString(env, 'ALERT_EMAIL_TO'),
    }),
  };
}

/** Um endereço só, sem espaço, vírgula nem `<>`: nada de lista ou "Nome <e-mail>". */
const ALERT_EMAIL_PATTERN = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** Destino do alerta, ou `null` se faltar a chave do Resend, o remetente ou o destinatário. */
export function buildAlertTarget(env: {
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  ALERT_EMAIL_TO?: string;
}): AlertStuckDeliveriesDeps['alert'] {
  const to = (env.ALERT_EMAIL_TO ?? '').trim();
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return null;
  if (to.length > 254 || !ALERT_EMAIL_PATTERN.test(to)) return null;
  return { mailer: new ResendMailer({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }), to };
}

/** Lê uma var/segredo que não está no tipo gerado do Env, sem `as`. */
function readOptionalString(env: object, key: string): string | undefined {
  const value: unknown = Reflect.get(env, key);
  return typeof value === 'string' ? value : undefined;
}
