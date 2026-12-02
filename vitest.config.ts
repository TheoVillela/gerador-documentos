import { defineConfig } from 'vitest/config';

// Testes de unidade rodam em Node (regras puras de src/domain e a API Hono).
// Os testes de integração com o runtime real dos Workers (@cloudflare/vitest-pool-workers)
// entram quando houver D1/R2 (tarefa de banco).
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
});
