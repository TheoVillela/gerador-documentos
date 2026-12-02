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

## Próximo passo
**T02. Domínio: pedido, token e interfaces.** Inclui mover as listas de status de `src/db/schema.ts` para `src/domain` (TODO no schema).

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
- Setup (02/12/2026): o npm 10 quebra ao instalar o Vitest 4 (`Cannot read properties of null (reading 'edgesOut')`). Use Node 24 / npm 11.
- O npm 11 bloqueia scripts de instalação não aprovados; `esbuild` e `workerd` estão aprovados em `allowScripts` no `package.json`.
- Decisões técnicas do setup estão em `docs/architecture.md`, seção 10.
