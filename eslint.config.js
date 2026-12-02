// @ts-check
import { defineConfig } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import astro from 'eslint-plugin-astro';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default defineConfig(
  {
    ignores: ['dist/', '.astro/', '.wrangler/', 'node_modules/', 'worker-configuration.d.ts'],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  astro.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    ...reactHooks.configs.flat.recommended,
  },
  {
    files: ['*.{js,mjs}', 'tests/**'],
    languageOptions: { globals: globals.node },
  },
  {
    // Regras de negócio puras: nada de Cloudflare, Hono ou infra aqui dentro.
    // Ver docs/architecture.md (hexagonal / ports and adapters).
    files: ['src/domain/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^cloudflare:',
              message: 'src/domain não pode depender da Cloudflare. Use uma interface.',
            },
            {
              regex: '^(@cloudflare/|@astrojs/cloudflare|wrangler|hono|drizzle-orm)',
              message: 'src/domain não pode depender de runtime/framework. Use uma interface.',
            },
            {
              regex: '(^|/)(infra|api|db)(/|$)',
              message:
                'src/domain não importa de src/infra, src/api nem src/db (a dependência é ao contrário).',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
