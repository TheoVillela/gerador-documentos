# Gerador de documentos

Site que gera recibo, contrato de aluguel, declaração de residência e contrato de prestação de serviços.
A pessoa preenche um formulário, vê uma prévia com marca d'água, paga com Pix e baixa o PDF, sem criar conta.
Projeto de aprendizado (arquitetura, produção, segurança) e de renda. Siga também o CLAUDE.md global.

## Leia antes de qualquer tarefa
- `docs/PROGRESSO.md`: onde paramos e qual é o próximo passo. **Sempre comece por aqui.**
- `docs/ideia.md`: público, MVP, monetização e restrições.
- `docs/architecture.md`: arquitetura aprovada (fonte da verdade), incluindo as decisões do setup (seção 10).
- `docs/backlog.md`: tarefas do MVP (quando existir).

## Stack
TypeScript 6 · Astro 7 + ilhas React 19 · Hono 4 em Cloudflare Workers · D1 + Drizzle · R2 · pdf-lib · Zod 4 · Turnstile · Resend · gateway Pix (Mercado Pago ou Asaas, a decidir) · Vitest 4 + Playwright · GitHub Actions + Wrangler 4.
Node 24 / npm 11 (o npm 10 quebra ao instalar o Vitest).

## Estrutura
- `src/worker.ts`: entrada do Worker. `/api/*` → Hono (`src/api/app.ts`), resto → Astro, cron → `scheduled()`
- `src/pages`: páginas Astro (SEO: `export const prerender = true`) · `src/components`: formulário gerado pelo schema
- `src/api`: rotas Hono · `src/domain`: regras puras + interfaces (o ESLint bloqueia Cloudflare/Hono/infra aqui)
- `src/infra`: implementações Cloudflare/gateway/e-mail · `src/templates/<doc>`: schema.ts, render.ts, meta.ts
- `src/db`: schema Drizzle + migrations · `tests/{unit,integration,e2e}`

## Comandos
- `npm run dev`: servidor local em http://localhost:4321 (Worker real no `workerd`)
- `npm test` · `npm run lint` · `npm run format` · `npm run typecheck` · `npm run build`
- `npm run check`: lint + formatação + tipos + testes (o mesmo que o CI). **Rode antes de dar a tarefa por terminada.**
- `npm run cf-typegen`: regenera `worker-configuration.d.ts` depois de mudar o `wrangler.jsonc`
- Banco: mudou `src/db/schema.ts` → `npm run db:generate -- --name <descricao>` (cria a migration; nunca edite migrations já commitadas) → `npm run db:migrate:local`
- Testes: projeto `unit` (rápido) e `integration` (D1 real via `getPlatformProxy`; helper `createTestD1()` em `tests/integration/helpers/d1.ts`). Só um: `npx vitest run --project unit`
- Deploy de staging: automático no push da `main` (GitHub Actions). O ambiente é escolhido no build: `CLOUDFLARE_ENV=staging npm run build && npx wrangler deploy --config dist/server/wrangler.json`
- Testes de API: `api.request('/api/...')` direto no app Hono, sem subir servidor.

## Subagentes (`.claude/agents/`)
Ciclo de cada tarefa do backlog: implementar → **test-engineer** (testes, obrigatório em pagamento e PDF) → `npm run check` → **code-reviewer** → **security-reviewer** quando tocar pagamento, webhooks, token, download de PDF, formulários, dados pessoais, segredos, dependências ou config da Cloudflare (e antes de todo deploy em produção) → corrigir achados → commit.
- `code-reviewer`: só lê; parecer sobre qualidade, arquitetura e regras do projeto.
- `test-engineer`: escreve e roda testes; não instala dependência sem aprovação.
- `security-reviewer`: só lê; riscos de segurança e LGPD com cenário de ataque e correção.

## Regras de negócio
- O pagamento só é confirmado pelo webhook do gateway (assinatura validada + consulta à API). Nunca pelo navegador.
- Webhooks são idempotentes (um processamento por `provider_ref`).
- O token do pedido é aleatório (32 bytes); no banco fica só o hash.
- Pedido (`orders`) é separado de pagamento (`payments`). Isso prepara a assinatura.
- Documento novo = nova pasta em `src/templates` + registro. Não mexer no núcleo.
- O pedido guarda `template_version`.
- Dados pessoais e PDFs são apagados após 30 dias (cron).

## O que NÃO fazer
- Não logar `form_data`, CPF, endereço ou e-mail.
- Não importar nada da Cloudflare em `src/domain`.
- Não commitar `.dev.vars`, chaves ou tokens.
- Não adicionar dependência sem justificar.
- Não aprovar `allowScripts` de pacote novo sem checar o que o script faz.
- Não pular os testes nos fluxos de pagamento e de geração de PDF.
