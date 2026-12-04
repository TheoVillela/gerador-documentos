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

- [x] T03. Adaptadores Cloudflare: D1, R2 e health (02/12/2026). `src/infra/d1` (repositórios com compare-and-set, `confirmPayment` em `batch`), `R2FileStorage`, `systemClock`, composition root em `src/api/deps.ts`, `createApi(build)`, `/api/health` com timeout. Binding R2 `FILES`. 228 testes no total. O test-engineer achou um bug na ordem do batch do `confirmPayment` (webhook repetido mudava o pedido em silêncio): corrigido, com teste de regressão. Revisões: aprovadas com ressalvas, corrigidas (`unknown_payment`/`payment_not_pending`, `erasePersonalData` com compare-and-set no `pdf_key`, health com `head` e log só do nome do erro). Checklist de deploy (bucket privado, ciclo de vida) em `architecture.md` seção 8.

- [ ] T04. Staging na Cloudflare: **pulada por enquanto** (precisa da conta Cloudflare e do token; ação do Theo).

- [x] T05. Templates e validadores brasileiros (02/12/2026). `src/domain/validation/br.ts` (CPF, CNPJ alfanumérico, CEP, BRL, data, texto em allowlist explícita com limpeza de texto colado), `fields.ts` (helpers de campo com metadados + schema, `optional`, `schemaFromFields`), `src/domain/templates.ts` (`defineTemplate` monta o schema e expõe só `generate`, que valida antes de desenhar), `src/templates/registry.ts` (registro vazio). 578 testes no total. Revisões: aprovadas com ressalvas, corrigidas. Pendências anotadas no backlog (T06 glifos da fonte, T07 formatadores, T08 formato do erro, T16 campos condicionais). Atenção: a ferramenta de escrita converte `\uXXXX` em caracteres literais; conferir regexes depois de editar.

- [x] T06. Motor de PDF (03/12/2026). `src/domain/pdf`: `PdfBuilder` (título, subtítulo, parágrafo, campo, assinatura, espaço; A4 com quebra de página preguiçosa, título sem ficar órfão, assinatura nunca partida, rodapé com aviso jurídico e "Página X de Y", marca d'água só na prévia, `MAX_PAGES`, datas do `Clock`) e `wrapText` (busca binária por linha). pdf-lib 1.17.1 com fontes padrão (sem fontkit); allowlist de texto reduzida ao WinAnsi, com teste que varre todos os caracteres aceitos contra as fontes. ESLint contém o pdf-lib em `src/domain/pdf`. CPU medida: recibo ~1 a 3 ms, contrato denso ~9 a 13 ms, primeira execução a frio 60 a 80 ms → provavelmente Workers Paid (ver `architecture.md`). O test-engineer achou 2 bugs (assinatura com nome longo partida entre páginas; laço infinito com largura negativa) e o code-reviewer 1 (última página em branco): corrigidos. Decisão pendente: formato da prévia (antes da T09).

- [x] T07. Template: recibo (03/12/2026). `src/domain/format` (`formatCpf`/`Cnpj`/`CpfOrCnpj`/`Cep`/`Brl`/`DateLong` e `amountInWords`, testado com um parser que lê o extenso de volta em ~7.500 valores); `src/templates/recibo` (schema, meta, render) registrado; `RenderOptions.createdAt`. Preço provisório R$ 9,90. Data sem limite "até hoje" (decisão do Theo). 912 testes. Revisões: aprovadas com ressalvas (crase em "referente a", vírgula sem documento do pagador, um só formatador de reais), corrigidas; notas para a T08/T09 no backlog.

- [x] T08. API: criar e consultar pedido (03/12/2026). Casos de uso `createOrder` e `getOrderSummary` em `src/domain/use-cases`; porta `CaptchaVerifier` + `TurnstileVerifier` (falha fechada); `POST /api/orders` (16 KB antes do JSON, 201/400/413/415/422/403/503) e `GET /api/orders/current` (token no `Authorization: Bearer`, mesmo 404 para ausente, mal formado ou inexistente); `no-store` e `secureHeaders`; logger tipado em `src/infra/log.ts`; `TURNSTILE_SECRET_KEY` em `secrets.required`. Decisões do Theo: token no fragmento do link + cabeçalho; e-mail só no checkout. 1057 testes. O test-engineer achou o 413 sem `no-store`; o code-reviewer, dois bloqueantes que só apareceriam fora da máquina (`fetch` sem `this` certo quebraria no workerd; tipos do `Env` dependiam do `.dev.vars` e o CI falharia): todos corrigidos com teste. Pendências para antes do deploy público anotadas no backlog (T04, T11, T17, T18).

- [x] Adoção da fábrica (03/12/2026). Processo de desenvolvimento virou o plugin `fabrica` (repositório privado `TheoVillela/fabrica`): maestro + implementer, test-engineer, code-reviewer, security-reviewer. O `CLAUDE.md` segue o contrato da fábrica (o específico dos antigos `.claude/agents/` foi para as seções Fluxos críticos, Segurança e Checklist de revisão). Backlog virou as issues #8 a #21, com labels `estado:*` e milestones. Formato da prévia decidido: PDF com texto cortado (detalhes na #9).

- [x] #9 (T09). Prévia com trechos bloqueados (03/12/2026), primeira tarefa feita pelo `/fabrica:maestro`. `PdfBuilder.locked` (na prévia o trecho nunca é desenhado; caixa de altura fixa que não revela o tamanho), recibo trava a quitação e a assinatura, caso de uso `getOrderPreview` (versão gravada, `createdAt` do relógio) e `GET /api/orders/current/preview` (Bearer, mesmo 404, `inline`, `no-store`, `nosniff`, sem R2, sem Turnstile). PDF final do recibo v1 idêntico byte a byte (snapshot estrutural + hash). 1137 testes; o test-engineer provou que o trecho bloqueado não está em lugar nenhum do arquivo. Revisões: segurança sem riscos (rate limit da prévia anotado na #18); código aprovado com ressalvas (falha do banco ia para o log de falha de geração, faltava `order_id`), corrigidas.

- [x] #16 (T16). Contrato de aluguel, declaração de residência e prestação de serviços (03/12/2026). Três pastas novas em `src/templates/` + helpers de texto em `src/templates/shared/`, sem tocar no núcleo. Regras entre campos (vencimento por forma de pagamento, valor da caução) via `check` do template, sem `showWhen`. Fiador e testemunhas preenchidos à mão (não coletamos dado de terceiro). Prévia mostra partes e 1ª cláusula; o resto e as assinaturas ficam bloqueados. 1603 testes (720 combinações do aluguel). O test-engineer achou pontuação dupla em `sentence()`; a revisão de código barrou 3 falhas jurídicas (sem vencimento na prestação, caução sem valor, fiador sem identificação) e a de segurança um regex com retrocesso cúbico: corrigidos. Páginas de SEO → #29; "Confira seus dados" → #30; pontos para o advogado na #21.
- [x] #11 (T11). Página do recibo e formulário gerado (03/12/2026, em revisão). Layout DocGen (`src/layouts/Base.astro`, fontes auto-hospedadas pela Fonts API do Astro), páginas estáticas `/`, `/<documento>` (todas do registro), `/pedido` e `/privacidade` (provisória). Ilha React `DocumentForm` com máscaras, dinheiro em centavos, validação com o mesmo schema do servidor (`buildTemplateSchema`), resumo de erros acessível e Turnstile (`action: 'create_order'`). Servidor confere `action` e `hostname` (`TURNSTILE_ALLOWED_HOSTNAMES`, lista vazia = recusa). CSP por página no `<meta>` do Astro (hashes) + `public/_headers`. Conceito: CSP com hashes e por que `frame-ancestors` só funciona em cabeçalho. **Ação local:** acrescentar `TURNSTILE_ALLOWED_HOSTNAMES=example.com` ao seu `.dev.vars` (ver `.dev.vars.example`), senão o captcha recusa tudo no dev.
- [x] #17 (T17). LGPD: limpeza automática e páginas legais (03/12/2026, em revisão). Prazos no domínio (`retentionDeadline`/`isExpired`: 48 h sem pagamento, 30 dias pago), usados no resumo, na prévia e no cron. Caso de uso `purgeExpiredOrders` (R2 primeiro, depois `erasePersonalData` com compare-and-set em `status` e `pdf_key`; lotes paginados por id, com teto). `scheduled()` em `src/scheduled.ts`, de hora em hora, com orçamento de 40 pedidos por execução (limite de 50 consultas ao D1 do Workers Free; override `PURGE_MAX_ORDERS_PER_RUN`), `ctx.waitUntil` e logs `cron.purge_*`. `/privacidade` reescrita e `/termos` nova (aviso jurídico), no rodapé e no formulário; textos de "30 dias" ajustados. Conceito: compare-and-set para não apagar um pedido que foi pago entre a leitura e a escrita, e paginação por chave (keyset) para um lote com falhas não prender o cron. **Pendência de lançamento (#21):** preencher `[CONTROLADOR]` e `[E-MAIL DE CONTATO]`.
- Visual e nome decididos (#10): DocGen, identidade do Figma do Theo. Protótipo das telas aprovado em 03/12/2026. Documento por IA fica para depois do MVP (M6, #24 a #28).

## Próximo passo
Fazer merge desta tarefa (#17, limpeza LGPD e páginas legais). Depois, o Pix com Mercado Pago (#12): conferir a taxa no simulador, escolher entre a Payments API e a Orders API, e criar a conta e as credenciais de teste (ação do Theo). Em seguida, subir o staging (T04, conta Cloudflare).

## Em aberto
- Gateway Pix: Mercado Pago (decidido em 03/12/2026).
- Preço por documento (testar entre R$ 9,90 e R$ 19,90).
- Nome do site e domínio.
- Plano Workers Paid (US$ 5/mês): os números de CPU da T06 indicam que vai precisar; confirmar no staging.
- Deploy de produção por tag/release: configurar no CI quando o staging estiver no ar.
- Conta Cloudflare + token para o deploy de staging (variável `CLOUDFLARE_ACCOUNT_ID` e segredo `CLOUDFLARE_API_TOKEN` no GitHub).

## Notas
- O projeto fica fora do OneDrive de propósito (sincronização quebra `node_modules` e `.git`).
- Lista de todos os sistemas planejados: `C:\Users\Usuario\projetos\SISTEMAS.md`.
- 02/12/2026: a máquina só tinha Node 22.14 (o `drizzle-orm` nunca tinha sido instalado). Instalado Node 26.14 / npm 11.21; `npm ci` + `check` verdes. Sugestão pendente: `engine-strict=true` no `.npmrc`.
- Setup (02/12/2026): o npm 10 quebra ao instalar o Vitest 4 (`Cannot read properties of null (reading 'edgesOut')`). Use Node 24 / npm 11.
- O npm 11 bloqueia scripts de instalação não aprovados; `esbuild` e `workerd` estão aprovados em `allowScripts` no `package.json`.
- Decisões técnicas do setup estão em `docs/architecture.md`, seção 10.
