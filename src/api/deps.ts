/**
 * Composition root: o ÚNICO lugar que sabe quais implementações concretas
 * (D1, R2, relógio do sistema) atendem às portas do domínio.
 * As rotas recebem `Deps` prontas; os testes passam fakes no lugar.
 */
import type { Clock, FileStorage, OrderRepository, PaymentRepository } from '../domain/ports';
import { createDb } from '../infra/d1/db';
import { D1OrderRepository } from '../infra/d1/order-repository';
import { D1PaymentRepository } from '../infra/d1/payment-repository';
import { R2FileStorage } from '../infra/r2-file-storage';
import { systemClock } from '../infra/system-clock';

/** Uma checagem de saúde: resolve se o componente responde, rejeita se não. */
export type HealthCheck = () => Promise<void>;

export interface Deps {
  orders: OrderRepository;
  payments: PaymentRepository;
  files: FileStorage;
  clock: Clock;
  healthChecks: Readonly<Record<string, HealthCheck>>;
}

export type BuildDeps = (env: Env) => Deps;

export const buildDeps: BuildDeps = (env) => {
  const db = createDb(env.DB);
  return {
    orders: new D1OrderRepository(db),
    payments: new D1PaymentRepository(db),
    files: new R2FileStorage(env.FILES),
    clock: systemClock,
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
