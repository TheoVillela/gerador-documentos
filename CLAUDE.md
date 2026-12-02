# Gerador de documentos

Site que gera recibo, contrato de aluguel, declaração de residência e contrato de prestação de serviços.
A pessoa preenche um formulário, vê uma prévia com marca d'água, paga com Pix e baixa o PDF, sem criar conta.
Projeto de aprendizado (arquitetura, produção, segurança) e de renda. Siga também o CLAUDE.md global.

## Leia antes de qualquer tarefa
- `docs/PROGRESSO.md`: onde paramos e qual é o próximo passo. **Sempre comece por aqui.**
- `docs/ideia.md`: público, MVP, monetização e restrições.
- `docs/architecture.md`: arquitetura aprovada (fonte da verdade).
- `docs/backlog.md`: tarefas do MVP (quando existir).

## Stack
TypeScript · Astro + ilhas React · Hono em Cloudflare Workers · D1 + Drizzle · R2 · pdf-lib · Zod · Turnstile · Resend · gateway Pix (Mercado Pago ou Asaas, a decidir) · Vitest + Playwright · GitHub Actions + Wrangler.

## Estrutura
- `src/pages`: páginas Astro · `src/components`: formulário gerado pelo schema
- `src/api`: rotas Hono · `src/domain`: regras puras + interfaces (sem Cloudflare)
- `src/infra`: implementações Cloudflare/gateway/e-mail · `src/templates/<doc>`: schema.ts, render.ts, meta.ts
- `src/db`: schema Drizzle + migrations · `tests/{unit,integration,e2e}`

## Comandos (a confirmar no setup)
- `npm run dev` (wrangler dev) · `npm test` · `npm run test:e2e` · `npm run lint` · `npm run build`
- Deploy: `wrangler deploy --env staging` / produção via CI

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
- Não pular os testes nos fluxos de pagamento e de geração de PDF.
