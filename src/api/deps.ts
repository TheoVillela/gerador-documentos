/**
 * Composition root: o ÚNICO lugar que sabe quais implementações concretas
 * (D1, R2, Turnstile, Mercado Pago, relógio do sistema) atendem às portas do domínio.
 * As rotas recebem `Deps` prontas; os testes passam fakes no lugar.
 */
import type {
  CaptchaVerifier,
  Clock,
  FileStorage,
  OrderRepository,
  PaymentRepository,
} from '../domain/ports';
import type { PaymentProvider } from '../domain/payments/provider';
import type { TemplateCatalog } from '../domain/templates';
import type { PurgeExpiredOrdersDeps } from '../domain/use-cases/purge-expired-orders';
import { createDb } from '../infra/d1/db';
import { D1OrderRepository } from '../infra/d1/order-repository';
import { D1PaymentRepository } from '../infra/d1/payment-repository';
import { MercadoPagoProvider } from '../infra/payments/mercadopago';
import { R2FileStorage } from '../infra/r2-file-storage';
import { systemClock } from '../infra/system-clock';
import { parseAllowedHostnames, TurnstileVerifier } from '../infra/turnstile';
import { templates } from '../templates';

/** Uma checagem de saúde: resolve se o componente responde, rejeita se não. */
export type HealthCheck = () => Promise<void>;

export interface Deps {
  orders: OrderRepository;
  payments: PaymentRepository;
  paymentProvider: PaymentProvider;
  files: FileStorage;
  clock: Clock;
  captcha: CaptchaVerifier;
  templates: TemplateCatalog;
  healthChecks: Readonly<Record<string, HealthCheck>>;
}

export type BuildDeps = (env: Env) => Deps;

export const buildDeps: BuildDeps = (env) => {
  const db = createDb(env.DB);
  return {
    orders: new D1OrderRepository(db),
    payments: new D1PaymentRepository(db),
    // Sem o segredo, só o checkout falha (500 + log), na primeira chamada ao gateway.
    // Sem o segredo do webhook, só o webhook recusa tudo (401 + log warn).
    paymentProvider: new MercadoPagoProvider({
      accessToken: env.MERCADOPAGO_ACCESS_TOKEN,
      webhookSecret: env.MERCADOPAGO_WEBHOOK_SECRET,
      now: () => systemClock.now(),
    }),
    files: new R2FileStorage(env.FILES),
    clock: systemClock,
    captcha: new TurnstileVerifier({
      secretKey: env.TURNSTILE_SECRET_KEY,
      allowedHostnames: parseAllowedHostnames(env.TURNSTILE_ALLOWED_HOSTNAMES),
    }),
    templates,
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
