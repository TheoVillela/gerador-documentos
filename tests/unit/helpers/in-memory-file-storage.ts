import type { FileStorage } from '../../../src/domain/ports';

/**
 * Storage em memória (no lugar do R2) para testes de unidade e de API.
 * Guarda cópias, registra as chamadas e pode falhar sob comando.
 */
export class InMemoryFileStorage implements FileStorage {
  readonly objects = new Map<string, { data: Uint8Array; contentType: string }>();
  readonly putCalls: string[] = [];
  readonly deleteCalls: string[] = [];
  /** Quando definido, `put` rejeita com este erro. */
  failOnPut: Error | null = null;
  /** Quando definido, `delete` rejeita com este erro. */
  failOnDelete: Error | null = null;
  /** Roda antes de cada `put` gravar (para encaixar uma corrida no meio da entrega). */
  beforePut: (() => Promise<void>) | null = null;

  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    this.putCalls.push(key);
    if (this.beforePut) await this.beforePut();
    if (this.failOnPut) throw this.failOnPut;
    this.objects.set(key, { data: new Uint8Array(data), contentType });
  }

  async get(key: string): Promise<Uint8Array | null> {
    const object = this.objects.get(key);
    return object ? new Uint8Array(object.data) : null;
  }

  async delete(key: string): Promise<void> {
    this.deleteCalls.push(key);
    if (this.failOnDelete) throw this.failOnDelete;
    this.objects.delete(key);
  }

  keys(): string[] {
    return [...this.objects.keys()];
  }
}
