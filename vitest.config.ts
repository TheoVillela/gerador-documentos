import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        // Regras puras (src/domain), templates e API Hono com dependências falsas. Rápidos.
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
        },
      },
      {
        // D1 de verdade (SQLite no workerd local) via getPlatformProxy, do wrangler.
        // Mais lentos: cada arquivo sobe um runtime.
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          testTimeout: 15_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
