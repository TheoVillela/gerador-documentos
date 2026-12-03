# Gerador de documentos

Site que gera recibo, contrato de aluguel, declaração de residência e contrato de prestação de serviços.
A pessoa preenche um formulário, vê uma prévia com marca d'água, paga com Pix e baixa o PDF, sem criar conta.
Projeto de aprendizado (arquitetura, produção, segurança) e de renda. Siga também o CLAUDE.md global.
Este projeto usa a fábrica (plugin `fabrica`): as tarefas vivem nas issues do GitHub e o `/fabrica:maestro` coordena os agentes.

## Leia antes de qualquer tarefa
- `docs/PROGRESSO.md`: onde paramos e qual é o próximo passo. **Sempre comece por aqui.**
- `docs/ideia.md`: público, MVP, monetização e restrições.
- `docs/architecture.md`: arquitetura aprovada (fonte da verdade), incluindo as decisões do setup (seção 10).
- Issues abertas: `gh issue list --label estado:pronta`. O `docs/backlog.md` virou histórico.

## Stack
TypeScript 6 · Astro 7 + ilhas React 19 · Hono 4 em Cloudflare Workers · D1 + Drizzle · R2 · pdf-lib · Zod 4 · Turnstile · Resend · gateway Pix (Mercado Pago ou Asaas, a decidir) · Vitest 4 + Playwright · GitHub Actions + Wrangler 4.
Node 24 / npm 11 (o npm 10 quebra ao instalar o Vitest).

## Estrutura
- `src/worker.ts`: entrada do Worker. `/api/*` → Hono (`src/api/app.ts`), resto → Astro, cron → `scheduled()`
- `src/pages`: páginas Astro (SEO: `export const prerender = true`) · `src/components`: formulário gerado pelo schema
- `src/api`: rotas Hono; composição das dependências em `src/api/deps.ts`
- `src/domain`: regras puras + interfaces (o ESLint bloqueia Cloudflare/Hono/infra aqui; pdf-lib só em `src/domain/pdf`)
- `src/infra`: implementações Cloudflare/gateway/e-mail/log · `src/templates/<doc>`: schema.ts, render.ts, meta.ts
- `src/db`: schema Drizzle + migrations · `tests/{unit,integration,e2e}`

## Comandos
- dev: `npm run dev` (http://localhost:4321, Worker real no `workerd`)
- test: `npm test` (só um projeto: `npx vitest run --project unit`)
- check: `npm run check` (lint + formatação + tipos + testes, o mesmo que o CI)
- build: `npm run build`
- deploy: staging automático no push da `main` (GitHub Actions). O ambiente é escolhido no build: `CLOUDFLARE_ENV=staging npm run build && npx wrangler deploy --config dist/server/wrangler.json`
- Outros: `npm run cf-typegen` depois de mudar o `wrangler.jsonc`. Banco: mudou `src/db/schema.ts` → `npm run db:generate -- --name <descricao>` (nunca edite migrations já commitadas) → `npm run db:migrate:local`

## Regras
- O pagamento só é confirmado pelo webhook do gateway (assinatura validada + consulta à API). Nunca pelo navegador.
- Webhooks são idempotentes (um processamento por `provider_ref`).
- O token do pedido é aleatório (32 bytes); no banco fica só o hash.
- Pedido (`orders`) é separado de pagamento (`payments`). Isso prepara a assinatura.
- Documento novo = nova pasta em `src/templates` + registro. Não mexer no núcleo.
- O pedido guarda `template_version`.
- Dados pessoais e PDFs são apagados após 30 dias (cron).
- Rotas Hono finas: validam com Zod, chamam o domínio, devolvem a resposta. Erros como `{ error: '<codigo>' }` com o status certo.

## O que não fazer
- Não logar `form_data`, CPF, CNPJ, endereço, nome ou e-mail.
- Não importar nada da Cloudflare em `src/domain`.
- Não commitar `.dev.vars`, chaves ou tokens.
- Não adicionar dependência sem justificar.
- Não aprovar `allowScripts` de pacote novo sem checar o que o script faz.
- Não pular os testes nos fluxos de pagamento e de geração de PDF.

## Fluxos críticos
Teste obrigatório. Onde mora cada teste: unidade e API em `tests/unit/` (rotas com `api.request('/api/...')` e fakes injetados); integração em `tests/integration/` (D1 real via `createTestD1()` de `tests/integration/helpers/d1.ts`); e2e em `tests/e2e/` (Playwright, quando existir).
- **Pagamento:** webhook com assinatura inválida é recusado; webhook válido mas não confirmado pela API do gateway não libera o pedido; mesmo `provider_ref` processado uma vez só; `paid` só pelo webhook.
- **PDF:** prévia com marca d'água e trechos bloqueados, final sem; acentos e caracteres especiais corretos; texto malicioso não quebra o layout; usa o `template_version` gravado.
- **Token:** dois tokens diferentes; no banco só o hash; token errado responde 404 (não 403).
- **Formulários:** obrigatório vazio, formato inválido, tamanho máximo, CPF/CNPJ com dígito errado, datas e valores impossíveis.
- **LGPD:** a limpeza de 30 dias apaga D1 **e** R2 (relógio falso, `vi.useFakeTimers()`).
- Dados de teste fictícios (CPF gerado com dígito válido); nunca dados reais.

## Segurança
Chame o `security-reviewer` quando a mudança tocar: pagamento, webhooks, token do pedido, download de PDF, formulários, dados pessoais, segredos, dependências ou config da Cloudflare (e antes de todo deploy em produção). Contexto: site sem login que recebe CPF, endereço e dados de contrato; Workers + D1 + R2.
- Webhook: assinatura com comparação em tempo constante, confirmação na API do gateway, idempotência no banco (UNIQUE), valor pago = `price_cents`.
- Token: `crypto.getRandomValues`, hash SHA-256, fora de logs e de URLs para terceiros (vai no fragmento `#` e no header `Authorization`).
- PDF: download exige token e status `paid`/`delivered`; chave do R2 não adivinhável; prévia nunca é guardada no R2.
- Entrada: Zod no servidor com tamanhos máximos; Turnstile verificado no servidor, fail-closed, na criação de pedido e no checkout.
- Saída: sem stack trace ou SQL nas respostas; CSP, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors`; CORS fechado.
- Segredos só em `wrangler secret`/`.dev.vars`; staging e produção não compartilham banco, bucket nem chaves; sandbox do gateway fora de produção.
- Dependências: `npm audit` sem alta/crítica no que vai para produção; `npm install-scripts ls` para conferir `allowScripts`.

## Checklist de revisão
- `src/domain` sem tipos da Cloudflare (`D1Database`, `R2Bucket`, `Env`, `ExecutionContext`), mesmo quando o lint não pega.
- Banco, storage, e-mail e pagamento só pelas interfaces do domínio (`OrderRepository`, `FileStorage`, `Mailer`, `PaymentProvider`); implementações em `src/infra`.
- Documento novo não toca no núcleo (rotas, tabelas, telas).
- Páginas de SEO com `export const prerender = true`.
- Mudança no schema do banco vem com migration do Drizzle.
- Sem `any`, `as` desnecessário ou `!` para calar o compilador.
- Logs JSON pelo logger de `src/infra/log.ts`, com `level`, `event` e ids.

## Ao fechar uma tarefa
- Atualizar `docs/PROGRESSO.md` (o que mudou, conceito aprendido, próximo passo).
- Registrar decisões novas em `docs/architecture.md` (seção 10).
