import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { R2FileStorage } from '../../src/infra/r2-file-storage';
import { createTestPlatform } from './helpers/d1';

/** Chave única por teste: os testes não dependem da ordem nem uns dos outros. */
const novaChave = () => `pdf/${crypto.randomUUID()}.pdf`;

/** Bytes fictícios com valores de 0 a 255 (pega problema de encoding/texto). */
function bytesDeTeste(tamanho = 512): Uint8Array {
  return Uint8Array.from({ length: tamanho }, (_, i) => i % 256);
}

describe('R2FileStorage (R2 real no workerd, em memória)', () => {
  let platform: Awaited<ReturnType<typeof createTestPlatform>>;
  let storage: R2FileStorage;

  beforeAll(async () => {
    platform = await createTestPlatform();
    storage = new R2FileStorage(platform.files);
  });

  afterAll(async () => {
    await platform?.dispose();
  });

  it('get devolve exatamente os mesmos bytes gravados no put', async () => {
    const chave = novaChave();
    const dados = bytesDeTeste();

    await storage.put(chave, dados, 'application/pdf');
    const lido = await storage.get(chave);

    expect(lido).toBeInstanceOf(Uint8Array);
    expect(Array.from(lido ?? [])).toEqual(Array.from(dados));
  });

  it('grava o contentType informado nos metadados do objeto', async () => {
    const chave = novaChave();

    await storage.put(chave, bytesDeTeste(16), 'application/pdf');

    const objeto = await platform.files.head(chave);
    expect(objeto?.httpMetadata?.contentType).toBe('application/pdf');
  });

  it('put na mesma chave substitui o conteúdo anterior', async () => {
    const chave = novaChave();
    await storage.put(chave, Uint8Array.of(1, 2, 3), 'application/pdf');

    await storage.put(chave, Uint8Array.of(9, 9), 'application/pdf');

    expect(Array.from((await storage.get(chave)) ?? [])).toEqual([9, 9]);
  });

  it('get de chave inexistente devolve null', async () => {
    expect(await storage.get(novaChave())).toBeNull();
  });

  it('delete remove o arquivo', async () => {
    const chave = novaChave();
    await storage.put(chave, bytesDeTeste(), 'application/pdf');

    await storage.delete(chave);

    expect(await storage.get(chave)).toBeNull();
  });

  it('delete de chave inexistente não lança erro', async () => {
    await expect(storage.delete(novaChave())).resolves.toBeUndefined();
  });

  it('delete só remove a chave indicada', async () => {
    const apagar = novaChave();
    const manter = novaChave();
    await storage.put(apagar, Uint8Array.of(1), 'application/pdf');
    await storage.put(manter, Uint8Array.of(2), 'application/pdf');

    await storage.delete(apagar);

    expect(Array.from((await storage.get(manter)) ?? [])).toEqual([2]);
  });
});
