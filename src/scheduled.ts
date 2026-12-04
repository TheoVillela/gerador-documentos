/**
 * Cron (`scheduled()` do Worker): limpeza dos dados vencidos (LGPD), de hora em hora.
 * Fica fora do `worker.ts` para ser testável sem o handler do Astro.
 */
import { buildPurgeDeps } from './api/deps';
import {
  purgeExpiredOrders,
  type PurgeExpiredOrdersDeps,
  type PurgeExpiredOrdersOptions,
} from './domain/use-cases/purge-expired-orders';
import { errorName, log } from './infra/log';

/*
 * Orçamento por execução. Limites da Cloudflare (conferidos em 03/12/2026):
 * - D1, "Queries per Worker invocation": 50 no Workers Free, 1000 no Paid
 *   (https://developers.cloudflare.com/d1/platform/limits/).
 * - Workers, "Subrequests to internal services" (R2 + D1): 1.000 no Free, 10.000 no Paid
 *   (https://developers.cloudflare.com/workers/platform/limits/#subrequests).
 *
 * Conta: cada lote custa 1 SELECT (`listExpired`) + 1 UPDATE por pedido (`erasePersonalData`);
 * o delete no R2 não é consulta ao D1, só subrequest. Com lotes de B pedidos e N lotes:
 * consultas ao D1 <= N × (B + 1). O laço para no teto sem fazer um SELECT a mais.
 * - Padrão: 40 pedidos = 4 lotes de 10 → 4 × 11 = 44 consultas (cabe nos 50 do Free,
 *   com folga); subrequests <= 44 + 40 deletes no R2 = 84 (bem abaixo de 1.000).
 * - Teto do override: 900 pedidos = 90 lotes de 10 → 990 consultas (cabe nos 1000 do Paid).
 * Com o cron de hora em hora, o padrão limpa até 960 pedidos por dia.
 */
export const PURGE_BATCH_SIZE = 10;
export const DEFAULT_PURGE_MAX_ORDERS = 40;
export const MAX_PURGE_MAX_ORDERS = 900;

/** Lotes que cabem em `maxOrders` (nunca passa de `maxOrders` pedidos por execução). */
export function purgeOptionsFor(maxOrders: number): PurgeExpiredOrdersOptions {
  const batchSize = Math.min(PURGE_BATCH_SIZE, maxOrders);
  return { batchSize, maxBatches: Math.floor(maxOrders / batchSize) };
}

/** Pior caso de consultas ao D1 numa execução: 1 SELECT + 1 UPDATE por pedido, por lote. */
export function maxD1QueriesFor(options: PurgeExpiredOrdersOptions): number {
  return options.maxBatches * (options.batchSize + 1);
}

/**
 * `PURGE_MAX_ORDERS_PER_RUN` (vars do wrangler): inteiro de 1 a 900. Ausente → padrão.
 * Inválido → padrão + log `warn` (a limpeza roda mesmo assim, com o orçamento seguro).
 */
export function parseMaxOrdersPerRun(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PURGE_MAX_ORDERS;
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
  if (Number.isSafeInteger(value) && value >= 1 && value <= MAX_PURGE_MAX_ORDERS) return value;
  log.warn({ event: 'cron.purge_config_invalid', error: 'invalid_purge_max_orders_per_run' });
  return DEFAULT_PURGE_MAX_ORDERS;
}

export const PURGE_OPTIONS = purgeOptionsFor(DEFAULT_PURGE_MAX_ORDERS);

/** Roda a limpeza e loga o resultado. Só ids, contagens e nome do erro: nada pessoal. */
export async function runPurge(
  deps: PurgeExpiredOrdersDeps,
  options: PurgeExpiredOrdersOptions = PURGE_OPTIONS,
): Promise<void> {
  const startedAt = Date.now();
  try {
    const result = await purgeExpiredOrders(deps, options);
    for (const failure of result.failures) {
      log.error({
        event: 'cron.purge_failed',
        order_id: failure.orderId,
        stage: failure.stage,
        error: errorName(failure.cause),
      });
    }
    if (result.capped) {
      // Fila acumulada: o resto fica para a próxima hora. Se repetir sempre, aumente
      // PURGE_MAX_ORDERS_PER_RUN (no Workers Paid) ou investigue a origem do volume.
      log.warn({ event: 'cron.purge_capped', erased: result.erased, batches: result.batches });
    }
    log.info({
      event: 'cron.purge_done',
      erased: result.erased,
      skipped: result.skipped,
      failed: result.failed,
      batches: result.batches,
      duration_ms: Date.now() - startedAt,
    });
  } catch (err) {
    // Ex.: banco fora do ar no `listExpired`. Relança para a execução aparecer como
    // falha no painel do cron; a próxima hora roda de novo.
    log.error({ event: 'cron.purge_crashed', error: errorName(err) });
    throw err;
  }
}

export function handleScheduled(
  env: Env,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  build: (env: Env) => PurgeExpiredOrdersDeps = buildPurgeDeps,
): void {
  const options = purgeOptionsFor(parseMaxOrdersPerRun(env.PURGE_MAX_ORDERS_PER_RUN));
  // `waitUntil`: o Worker continua vivo até a limpeza terminar.
  ctx.waitUntil(runPurge(build(env), options));
}
