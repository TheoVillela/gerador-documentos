import type { FileStorage } from '../domain/ports';

export class R2FileStorage implements FileStorage {
  constructor(private readonly bucket: R2Bucket) {}

  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    await this.bucket.put(key, data, { httpMetadata: { contentType } });
  }

  async get(key: string): Promise<Uint8Array | null> {
    const object = await this.bucket.get(key);
    if (!object) return null;
    return new Uint8Array(await object.arrayBuffer());
  }

  /** O R2 já é idempotente: apagar uma chave inexistente não dá erro. */
  async delete(key: string): Promise<void> {
    await this.bucket.delete(key);
  }
}
