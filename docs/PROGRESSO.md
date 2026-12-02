# Progresso

Atualize este arquivo no fim de cada sessão.

## Etapas da skill `novo-projeto`
- [x] 1. Entender a ideia → `docs/ideia.md` (aprovado em 02/12/2026)
- [x] 2. Arquitetura → `docs/architecture.md` (aprovada em 02/12/2026)
- [x] 3. Repositório: Astro + Hono + Worker, lint, Prettier, Vitest, CI, README (concluído em 02/12/2026). GitHub: `TheoVillela/gerador-documentos`, CI #1 verde.
- [x] 4. CLAUDE.md do projeto (atualizado com os comandos reais em 02/12/2026)
- [x] 5. Subagentes em `.claude/agents/`: code-reviewer, test-engineer, security-reviewer (02/12/2026; ciclo de uso descrito no CLAUDE.md)
- [x] 6. Backlog do MVP → `docs/backlog.md` (aprovado em 02/12/2026; 21 tarefas em 5 marcos)
- [ ] 7. Ciclo de trabalho por tarefa (em andamento)

## Tarefas do backlog
- [x] T01. Banco de dados: D1 + Drizzle (02/12/2026). Schema `orders`/`payments` com UNIQUE, FK, CHECKs e índices; migration `0000_init`; 14 testes de integração em D1 real. Code review: aprovado com ressalvas (documentação), corrigidas. Desvio: `getPlatformProxy` no lugar do pool-workers (ver `architecture.md`, seção 10).

- [x] T02. Domínio: pedido, token e interfaces (02/12/2026). `orders.ts` (máquina de estados, `isExpired`, `newDraftOrder`), `token.ts` (32 bytes base64url + SHA-256), `payments/payment.ts` (`chargeConfirmsPayment`), portas em `ports.ts` e `payments/provider.ts`. Status agora vêm do domínio (o schema importa). 123 testes de unidade novos. Code review e security review: aprovados com ressalvas, corrigidas (portas com um método por transição, `PaymentRepository.confirmPayment` atômico, `WebhookRequest.url`, `listExpired` sem dados pessoais). Pontos para tarefas futuras anotados no backlog (T03, T08, T12, T13, T17).

## Próximo passo
**T03. Adaptadores Cloudflare: D1, R2 e health.** Implementar as portas da T02 em `src/infra` (ver critérios novos no backlog: compare-and-set via `meta.changes`, `confirmPayment` com `db.batch`). PRs da T01 (#1) e da T02 aguardando merge (a T02 é empilhada na T01).

## Em aberto
- Gateway Pix (Mercado Pago ou Asaas): decidir na tarefa de pagamento.
- Preço por documento (testar entre R$ 9,90 e R$ 19,90).
- Nome do site e domínio.
- Visual: prototipar as telas antes de codar o front.
- Deploy de produção por tag/release: configurar no CI quando o staging estiver no ar.
- Conta Cloudflare + token para o deploy de staging (variável `CLOUDFLARE_ACCOUNT_ID` e segredo `CLOUDFLARE_API_TOKEN` no GitHub).

## Notas
- O projeto fica fora do OneDrive de propósito (sincronização quebra `node_modules` e `.git`).
- Lista de todos os sistemas planejados: `C:\Users\Usuario\projetos\SISTEMAS.md`.
- 02/12/2026: a máquina só tinha Node 22.14 (o `drizzle-orm` nunca tinha sido instalado). Instalado Node 26.14 / npm 11.21; `npm ci` + `check` verdes. Sugestão pendente: `engine-strict=true` no `.npmrc`.
- Setup (02/12/2026): o npm 10 quebra ao instalar o Vitest 4 (`Cannot read properties of null (reading 'edgesOut')`). Use Node 24 / npm 11.
- O npm 11 bloqueia scripts de instalação não aprovados; `esbuild` e `workerd` estão aprovados em `allowScripts` no `package.json`.
- Decisões técnicas do setup estão em `docs/architecture.md`, seção 10.
