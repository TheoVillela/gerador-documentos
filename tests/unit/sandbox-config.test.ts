import { describe, expect, it } from 'vitest';
import { readWranglerConfig } from '../helpers/wrangler-config';

/**
 * O nome "mágico" do sandbox do Mercado Pago só pode existir fora de produção. O adaptador já
 * recusa em produção (checkout 500), mas o erro certo é nunca chegar a configurar.
 */
describe('MERCADOPAGO_TEST_PAYER_FIRST_NAME no wrangler.jsonc', () => {
  it('produção (topo) não define', () => {
    expect(readWranglerConfig().vars).not.toHaveProperty('MERCADOPAGO_TEST_PAYER_FIRST_NAME');
  });

  it('staging usa APRO (o sandbox aprova o Pix sozinho)', () => {
    expect(readWranglerConfig('staging').vars).toMatchObject({
      ENVIRONMENT: 'staging',
      MERCADOPAGO_TEST_PAYER_FIRST_NAME: 'APRO',
    });
  });
});
