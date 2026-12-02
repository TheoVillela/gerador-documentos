# Progresso

Atualize este arquivo no fim de cada sessão.

## Etapas da skill `novo-projeto`
- [x] 1. Entender a ideia → `docs/ideia.md` (aprovado em 02/12/2026)
- [x] 2. Arquitetura → `docs/architecture.md` (aprovada em 02/12/2026)
- [ ] 3. Repositório: esqueleto pronto e validado em 02/12/2026 (Astro + Hono + Worker, lint, Prettier, Vitest, CI, README, `.gitignore`, `.dev.vars.example`). **Falta:** copiar para `C:\Users\Usuario\projetos\gerador-documentos`, rodar `npm install` + `npm run check` no Windows, primeiro commit e criar o repositório no GitHub.
- [x] 4. CLAUDE.md do projeto (atualizado com os comandos reais em 02/12/2026)
- [ ] 5. Subagentes em `.claude/agents/`: code-reviewer, test-engineer, security-reviewer
- [ ] 6. Backlog do MVP → `docs/backlog.md` (aguarda aprovação)
- [ ] 7. Ciclo de trabalho por tarefa

## Próximo passo
**Fechar a etapa 3 na máquina do Theo:** extrair o esqueleto na pasta do projeto, `npm install`, `npm run check`, `npm run dev` (abrir `/api/health`), `git init` + primeiro commit, criar o repositório no GitHub e dar push (o CI deve ficar verde). Depois: **etapa 5 (subagentes)**.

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
