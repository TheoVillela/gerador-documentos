# Gerador de documentos

Site que gera recibo, contrato de aluguel, declaração de residência e contrato de prestação de serviços.
A pessoa preenche um formulário, vê uma prévia com marca d'água, paga com Pix e baixa o PDF, sem criar conta.

- Ideia e escopo do MVP: [`docs/ideia.md`](docs/ideia.md)
- Arquitetura: [`docs/architecture.md`](docs/architecture.md)
- Onde paramos: [`docs/PROGRESSO.md`](docs/PROGRESSO.md)

## Requisitos

- **Node 24** ou mais novo (já vem com **npm 11**). O npm 10 tem um bug que quebra a instalação do Vitest.
- Git.
- Conta na Cloudflare: só para deploy. Para rodar localmente, não precisa.

## Começando

```bash
npm install
cp .dev.vars.example .dev.vars   # no Windows: copy .dev.vars.example .dev.vars
npm run db:migrate:local         # cria as tabelas no banco local
npm run dev                      # http://localhost:4321
```

Teste rápido: abra `http://localhost:4321/api/health`, que deve responder `{"status":"ok"}`.

> **Scripts de instalação:** o npm 11 bloqueia `postinstall` de pacotes que não foram aprovados.
> Os aprovados ficam em `allowScripts` no `package.json` (hoje: `esbuild` e `workerd`).
> Se uma atualização trouxer um pacote novo com script, rode `npm install-scripts ls` e aprove só o que fizer sentido.

## Comandos

| Comando                    | O que faz                                                              |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run dev`              | Servidor local (Astro + Worker rodando no `workerd`, como em produção) |
| `npm test`                 | Testes de unidade e de integração (Vitest)                             |
| `npm run test:watch`       | Testes em modo observação                                              |
| `npm run lint`             | ESLint                                                                 |
| `npm run format`           | Formata tudo com Prettier                                              |
| `npm run typecheck`        | Gera os tipos do Worker (`wrangler types`) e roda `astro check`        |
| `npm run check`            | Lint + formatação + tipos + testes (o mesmo que o CI)                  |
| `npm run db:generate`      | Gera uma migration a partir de `src/db/schema.ts` (Drizzle)            |
| `npm run db:migrate:local` | Aplica as migrations no banco local do `npm run dev`                   |
| `npm run build`            | Build de produção em `dist/`                                           |
| `npm run preview`          | Build e roda o Worker gerado localmente                                |

## Como o código está organizado

```
src/
  worker.ts      ← entrada do Worker: /api → Hono, resto → Astro, cron → scheduled
  api/           ← rotas Hono
  pages/         ← páginas Astro
  components/    ← formulário React gerado pelo schema
  domain/        ← regras de negócio puras (o lint proíbe importar Cloudflare/Hono/infra)
  infra/         ← implementações Cloudflare, gateway Pix, e-mail
  templates/     ← um diretório por documento (schema.ts, render.ts, meta.ts)
  db/            ← schema Drizzle + migrations
tests/
  unit/  integration/  e2e/
```

Páginas são renderizadas no servidor por padrão (`output: 'server'`). Páginas de conteúdo e SEO
devem declarar `export const prerender = true` para virar HTML estático.

## Ambientes e deploy

| Ambiente | Como                                                                         |
| -------- | ---------------------------------------------------------------------------- |
| Local    | `npm run dev`                                                                |
| Staging  | Automático pelo GitHub Actions a cada push na `main` (depois de configurado) |
| Produção | Por tag/release (a configurar)                                               |

O ambiente do Wrangler é escolhido **no build**, pela variável `CLOUDFLARE_ENV` (ex.: `staging`), e não no `wrangler deploy`.

Variáveis do **build** (não são segredos; vão no HTML e não entram no `.dev.vars`):

- `PUBLIC_TURNSTILE_SITE_KEY`: site key do Turnstile. Obrigatória (e não pode ser a de teste) com `CLOUDFLARE_ENV` definido.
- `PUBLIC_SITE_URL`: origem pública do site (ex.: `https://seu-dominio`), a mesma do `SITE_URL` do Worker. Com ela saem a URL canônica, o `og:url` e o sitemap com URLs, e o `robots.txt` libera os buscadores só num build de produção (`CLOUDFLARE_ENV` ausente ou `production`), com `Disallow: /api/`, `Disallow: /pedido/` e `Disallow: /pedido$`. Staging, qualquer outro ambiente ou build sem a variável: `Disallow: /` (bloqueia tudo), sem canônica quando falta a variável. Só https (http só em localhost) e sem caminho; inválida quebra o build.

Para ligar o deploy de staging no GitHub:

1. Em **Settings → Environments**, crie o ambiente `staging`.
2. Em **Settings → Secrets and variables → Actions**:
   - segredo `CLOUDFLARE_API_TOKEN` (token com permissão "Edit Cloudflare Workers");
   - variável `CLOUDFLARE_ACCOUNT_ID`.
   - no environment `staging`, as variáveis `PUBLIC_TURNSTILE_SITE_KEY` e `PUBLIC_SITE_URL`.

Enquanto a variável `CLOUDFLARE_ACCOUNT_ID` não existir, o CI só roda lint, tipos, testes e build.

## Segredos

Nunca vão para o git. Localmente ficam em `.dev.vars` (ignorado). Em staging e produção:

```bash
npx wrangler secret put NOME --env staging
```
