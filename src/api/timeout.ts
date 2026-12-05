export class TimeoutError extends Error {
  override name = 'TimeoutError';
}

/** Rejeita com `TimeoutError` se a promessa não terminar em `ms`; o timer é sempre limpo. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
