/**
 * Caso de uso: limpeza diária (LGPD). Apaga os dados pessoais e o PDF dos pedidos
 * vencidos e mantém só o anônimo para métricas (status, template, versão, valor, datas).
 *
 * Ordem por pedido: primeiro o PDF no storage, depois o banco. Na ordem inversa, uma
 * falha no storage deixaria um PDF órfão, sem nenhuma referência para apagá-lo depois.
 * Falha no storage → o pedido fica como está (com o `pdfKey`) e o cron de amanhã tenta de novo.
 */
import type { Clock, FileStorage, OrderRepository } from '../ports';

export interface PurgeExpiredOrdersDeps {
  orders: OrderRepository;
  files: FileStorage;
  clock: Clock;
}

export interface PurgeExpiredOrdersOptions {
  /** Pedidos por consulta ao banco. */
  batchSize: number;
  /** Teto de lotes por execução: limita a CPU do cron. O que sobrar fica para o dia seguinte. */
  maxBatches: number;
}

export interface PurgeFailure {
  orderId: string;
  /** Onde falhou: no storage (PDF) ou no banco (apagamento). */
  stage: 'storage' | 'database';
  /** Para o log, só o nome do erro (a mensagem pode carregar dado). */
  cause: unknown;
}

export interface PurgeExpiredOrdersResult {
  /** Pedidos com dados (e PDF, se havia) apagados. */
  erased: number;
  /** O pedido mudou entre a leitura e o apagamento (compare-and-set falso): fica para amanhã. */
  skipped: number;
  /** Falhas (storage ou banco): ficam para amanhã. Detalhes em `failures`. */
  failed: number;
  batches: number;
  /**
   * Parou no teto de lotes com o último lote cheio: provavelmente sobrou fila para a
   * próxima execução. Se acontecer sempre, o orçamento por execução está pequeno.
   */
  capped: boolean;
  failures: PurgeFailure[];
}

function assertPositiveInteger(name: string, value: number) {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be an integer >= 1`);
  }
}

export async function purgeExpiredOrders(
  deps: PurgeExpiredOrdersDeps,
  options: PurgeExpiredOrdersOptions,
): Promise<PurgeExpiredOrdersResult> {
  assertPositiveInteger('batchSize', options.batchSize);
  assertPositiveInteger('maxBatches', options.maxBatches);

  // Um instante só para a execução inteira: o mesmo critério em todos os lotes.
  const now = deps.clock.now();
  const result: PurgeExpiredOrdersResult = {
    erased: 0,
    skipped: 0,
    failed: 0,
    batches: 0,
    capped: false,
    failures: [],
  };
  let afterId: string | undefined;

  while (result.batches < options.maxBatches) {
    const batch = await deps.orders.listExpired(now, options.batchSize, afterId);
    if (batch.length === 0) break;
    result.batches++;

    for (const ref of batch) {
      if (ref.pdfKey !== null) {
        try {
          await deps.files.delete(ref.pdfKey);
        } catch (cause) {
          result.failed++;
          result.failures.push({ orderId: ref.id, stage: 'storage', cause });
          continue;
        }
      }
      try {
        if (await deps.orders.erasePersonalData(ref)) result.erased++;
        else result.skipped++;
      } catch (cause) {
        result.failed++;
        result.failures.push({ orderId: ref.id, stage: 'database', cause });
      }
    }

    // Paginação por id: quem falhou neste lote não volta no próximo (sem laço infinito).
    afterId = batch[batch.length - 1].id;
    if (batch.length < options.batchSize) break;
    // Lote cheio no último lote permitido: há (provavelmente) mais para a próxima execução.
    if (result.batches === options.maxBatches) result.capped = true;
  }

  return result;
}
