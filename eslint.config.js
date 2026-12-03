// @ts-check
import { defineConfig } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import astro from 'eslint-plugin-astro';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

// Regras de negócio puras: nada de Cloudflare, Hono ou infra aqui dentro.
// Ver docs/architecture.md (hexagonal / ports and adapters).
const domainPatterns = [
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
];

// O pdf-lib fica contido em src/domain/pdf: o resto usa o PdfBuilder. Trocar o
// motor de PDF um dia mexe em uma pasta só.
const pdfLibPattern = {
  regex: '^(pdf-lib|@pdf-lib/)',
  message: 'Use o PdfBuilder de src/domain/pdf; só ele importa o pdf-lib.',
};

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
    files: ['src/**'],
    ignores: ['src/domain/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: [pdfLibPattern] }] },
  },
  {
    files: ['src/domain/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [...domainPatterns, pdfLibPattern] }],
    },
  },
  {
    files: ['src/domain/pdf/**'],
    rules: { 'no-restricted-imports': ['error', { patterns: domainPatterns }] },
  },
  prettier,
);
