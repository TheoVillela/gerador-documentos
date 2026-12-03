# Backlog do MVP

> **As tarefas abertas vivem nas issues do GitHub; este arquivo é o histórico.** Criadas em 03/12/2026 com `/fabrica:backlog-para-issues`: [T04](https://github.com/TheoVillela/gerador-documentos/issues/8) · [T09](https://github.com/TheoVillela/gerador-documentos/issues/9) · [T10](https://github.com/TheoVillela/gerador-documentos/issues/10) · [T11](https://github.com/TheoVillela/gerador-documentos/issues/11) · [T12](https://github.com/TheoVillela/gerador-documentos/issues/12) · [T13](https://github.com/TheoVillela/gerador-documentos/issues/13) · [T14](https://github.com/TheoVillela/gerador-documentos/issues/14) · [T15](https://github.com/TheoVillela/gerador-documentos/issues/15) · [T16](https://github.com/TheoVillela/gerador-documentos/issues/16) · [T17](https://github.com/TheoVillela/gerador-documentos/issues/17) · [T18](https://github.com/TheoVillela/gerador-documentos/issues/18) · [T19](https://github.com/TheoVillela/gerador-documentos/issues/19) · [T20](https://github.com/TheoVillela/gerador-documentos/issues/20) · [T21](https://github.com/TheoVillela/gerador-documentos/issues/21).

> Etapa 6 da skill `novo-projeto`. Status: **APROVADO em 02/12/2026**.
> Base: `docs/ideia.md` e `docs/architecture.md`.

## Como ler
- As tarefas estão **na ordem de execução**. Cada uma termina com o sistema funcionando e o CI verde.
- **Tamanho:** P (uma sessão), M (duas ou três sessões), G (várias sessões; pode ser quebrada).
- **Ciclo de toda tarefa** (ver `CLAUDE.md`): implementar → `test-engineer` → `npm run check` → `code-reviewer` → `security-reviewer` (quando marcado 🔒) → corrigir → commit → atualizar `PROGRESSO.md`.
- **Dependência nova** só entra na tarefa que a lista, com a justificativa escrita aqui.
- "Definição de MVP no ar" = a pessoa gera, paga e baixa os 4 documentos em produção, sem conta.

## Marcos
| Marco | Resultado | Tarefas |
|---|---|---|
| M1. Fundação | Banco, storage e domínio prontos; staging no ar | T01–T04 |
| M2. Documento | Recibo gerado em PDF com marca d'água | T05–T07 |
| M3. Pedido | Formulário → pedido → prévia, no navegador | T08–T11 |
| M4. Pagamento e entrega | Pix em sandbox → PDF final → download e e-mail | T12–T15 |
| M5. Lançamento | 4 documentos, LGPD, segurança, e2e, produção | T16–T21 |

---

## M1. Fundação

### T01. Banco de dados: D1 + Drizzle · M
**Objetivo:** tabelas `orders` e `payments` (modelo da seção 3 da arquitetura) com migrations versionadas, rodando localmente.
**Feito quando:**
- Schema Drizzle em `src/db/schema.ts`, migration gerada em `src/db/migrations/`.
- Binding `DB` no `wrangler.jsonc` (local; staging entra na T04). `npm run cf-typegen` atualizado.
- Restrições no banco: `token_hash` UNIQUE, `payments.provider_ref` UNIQUE (base da idempotência), FK `payments.order_id`, índice em `orders.expires_at`.
- Scripts `db:generate` e `db:migrate:local` no `package.json`.
- Testes de integração rodando no runtime real dos Workers (`tests/integration/`), com um teste que aplica as migrations e insere um pedido.
**Dependências novas:** `drizzle-orm` (ORM com tipos, roda no Worker), `drizzle-kit` (dev: gera migrations), `@cloudflare/vitest-pool-workers` (dev) **substituído na execução** por `getPlatformProxy()` do wrangler, sem dependência nova (ver `architecture.md`, seção 10).
**Conceito:** migrations versionadas; restrições no banco como última linha de defesa.

### T02. Domínio: pedido, token e interfaces · M
**Objetivo:** as regras centrais em `src/domain`, sem Cloudflare, 100% testadas.
**Feito quando:**
- `token.ts`: gera token de 32 bytes (`crypto.getRandomValues`), codifica em base64url, calcula o hash SHA-256.
- `orders.ts`: máquina de estados `draft → awaiting_payment → paid → delivered` (e `expired`), com transições inválidas rejeitadas; cálculo de `expires_at` (30 dias).
- Interfaces (portas): `OrderRepository`, `PaymentRepository` (acrescentada na revisão), `FileStorage`, `Mailer`, `PaymentProvider`, `Clock`.
- Testes de unidade para todas as transições, para o token e para o prazo (com relógio falso).
**Conceito:** máquina de estados; *ports and adapters*; injeção de dependência. 🔒

### T03. Adaptadores Cloudflare: D1, R2 e health · M
**Objetivo:** implementar as portas em `src/infra` e ligar na API.
**Feito quando:**
- `D1OrderRepository`, `D1PaymentRepository` (Drizzle) e `R2FileStorage` implementam as interfaces da T02.
- Cada `mark*` é compare-and-set (`UPDATE ... WHERE id = ? AND status = <origem>`, resultado por `meta.changes`); `confirmPayment` é atômico (`db.batch`) e idempotente por `provider_ref`. Testes: segunda chamada devolve `false` / `already_processed`; pedido `expired` devolve `order_not_payable`.
- `listExpired` devolve só `id` e `pdfKey` (sem dados pessoais).
- Binding `FILES` (R2) no `wrangler.jsonc`.
- `GET /api/health` checa D1 e R2 e responde 200, ou 503 com o componente que falhou (sem detalhes internos).
- Montagem das dependências num único lugar (ex.: `src/api/deps.ts`), para os testes trocarem por fakes.
- Testes de integração dos repositórios; testes da rota de health com fakes.
**Conceito:** composição de dependências (*composition root*).

### T04. Staging na Cloudflare · P
**Objetivo:** primeiro deploy automático em staging.
**Feito quando:**
- Conta Cloudflare criada; D1 `gerador-documentos-staging` e bucket R2 de staging criados e configurados em `env.staging`.
- Variável `CLOUDFLARE_ACCOUNT_ID` e segredo `CLOUDFLARE_API_TOKEN` (permissões mínimas) no GitHub, no ambiente `staging`.
- CI roda as migrations do D1 de staging antes do deploy.
- O D1 de staging já está declarado no `wrangler.jsonc` (T01) sem `database_id`: criar o banco antes (`wrangler d1 create gerador-documentos-staging`) e gravar o id, ou confirmar que `wrangler d1 migrations apply DB --env staging --remote` funciona com o provisionamento automático.
- `https://<staging>/api/health` responde 200. Monitor do UptimeRobot apontado para ele.
- `npx wrangler secret put TURNSTILE_SECRET_KEY --env staging` (sem ele, todo `POST /api/orders` dá 500). Produção usa a chave real, nunca a de teste `1x…AA` (que aceita qualquer token).
- Com o staging no ar: fazer um `GET /api/orders/current` com token falso e conferir no Workers Logs e no `wrangler tail` que o cabeçalho `Authorization` aparece mascarado.
**Conceito:** ambientes isolados; princípio do menor privilégio em tokens. 🔒

---

## M2. Documento

### T05. Sistema de templates e validadores brasileiros · M
**Objetivo:** o "contrato" de um documento e o registro, sem nenhum documento específico no núcleo.
**Feito quando:**
- Tipo `DocumentTemplate` (`meta`, `schema`, `render`) e `src/templates/index.ts` (registro por `id` e `version`).
- Validadores Zod reutilizáveis em `src/domain/validation/`: CPF, CNPJ (dígito verificador), CEP, valor em centavos, data, texto com tamanho máximo e caracteres permitidos.
- Metadados do campo para gerar o formulário: rótulo, tipo, máscara, ajuda.
- (Feito na revisão) `defineTemplate` gera o schema a partir dos campos e expõe só `generate` (valida e depois desenha); CNPJ alfanumérico; texto em allowlist explícita.
- Testes com CPFs/CNPJs válidos e inválidos (fictícios) e limites de tamanho.
**Conceito:** *open/closed principle*; validação única cliente/servidor.

### T06. Motor de PDF · M
**Objetivo:** helpers de `pdf-lib` para escrever documentos A4 bonitos e seguros.
**Feito quando:**
- ~~Fonte TTF embutida~~ → fontes padrão do PDF (Times, WinAnsi), sem fontkit (ver `architecture.md` seção 10).
- Helpers: título, parágrafo com quebra de linha automática, campos rotulados, assinatura, rodapé com aviso jurídico ("modelo de documento, não substitui orientação jurídica").
- Marca d'água diagonal repetida em todas as páginas da prévia.
- Texto do usuário tratado como texto puro (sem quebra de layout com textos longos, quebras de linha ou caracteres estranhos). Texto só via `page.drawText` do pdf-lib (nunca montar o content stream à mão); palavra longa sem espaço é quebrada no meio.
- Teste que percorre TODOS os caracteres aceitos por `TEXT_CHARS` (`src/domain/validation/br.ts`) e confirma que a fonte embutida tem o glifo de cada um (validador e fonte não podem divergir).
- **Medição de CPU** gerando um PDF no Worker local; resultado anotado em `architecture.md` (decide se precisamos do Workers Paid).
- Testes: o PDF gerado abre, tem N páginas, contém os textos esperados; a prévia tem a marca d'água e o final não.
**Dependências novas:** `pdf-lib` 1.17.1 (gera PDF em JS puro, já aprovado na arquitetura). O `@pdf-lib/fontkit` não foi necessário.
**Conceito:** medir antes de otimizar; limites de CPU no serverless. 🔒

### T07. Template: recibo · P
**Objetivo:** o primeiro documento de ponta a ponta no motor.
**Feito quando:**
- `src/templates/recibo/` com `meta.ts` (nome, slug, preço, versão 1), `schema.ts` e `render.ts`.
- Valor por extenso em reais ("R$ 150,00 (cento e cinquenta reais)") com testes de casos difíceis (centavos, mil, milhão, zero).
- Teste "snapshot" do texto do recibo gerado com dados fictícios.
- `formatCpf`/`formatCnpj`/`formatCep` em `br.ts` para o PDF; `cpfOrCnpjField` devolve 11 (CPF) ou 14 (CNPJ) caracteres.
- ~~Limite relativo de data ("até hoje")~~ → decidido em 03/12/2026: o recibo aceita data futura (recibo de aluguel costuma ser preparado antes do pagamento); faixa fixa 2000-01-01 a 2100-12-31. Se um documento futuro precisar de limite relativo, o schema terá de receber o `Clock` (hoje ele é fixo).
- `PdfBuilder.create({ title: meta.name, createdAt: clock.now(), ... })`: título dos metadados sempre do `meta`, nunca dado da pessoa.
- Teste de "pior entrada": todos os campos no `maxLength` (inclusive textarea cheio de linhas em branco) gera PDF abaixo de `MAX_PAGES`; se precisar, limitar o número de linhas do textarea no schema.
- Rótulos de `field()` curtos (rótulo mais largo que a página lança `RangeError`).
**Conceito:** testes de caracterização (snapshot) com cuidado.

---

## M3. Pedido

### T08. API: criar e consultar pedido · M
**Objetivo:** `POST /api/orders` e `GET /api/orders/current` (token no cabeçalho `Authorization: Bearer`; decidido em 03/12/2026, ver `architecture.md` seção 10).
**Feito quando:**
- `POST` valida `template_id` + dados com o schema do template, verifica o Turnstile **no servidor**, cria o pedido `draft` com `template_version` e preço, devolve o token (uma única vez).
- `GET` devolve só o status e o que a tela precisa (sem dados pessoais desnecessários). Token desconhecido → 404.
- Limite de tamanho do corpo da requisição **antes** de interpretar o JSON (`bodyLimit` do Hono, ~16 KB); erros em JSON `{ error: '<codigo>' }`.
- Erro de validação: `{ error: 'invalid_form', fields: [{ path, message }] }` só com campos conhecidos; chave extra devolve só o código (o Zod repete o NOME da chave, que pode trazer dado pessoal). Nunca logar `error.issues` nem os dados.
- Token mal formado responde o mesmo 404 de token inexistente (`isValidTokenFormat` antes de `hashToken`, que lança).
- Decidir onde o token trafega: no path ele aparece nos logs de requisição do Workers. Opções: header `Authorization: Bearer` nas chamadas de API ou aceitar o risco e registrar em `architecture.md`.
- Gravar o `form_data` normalizado (saída do `schema.parse`) + `template_version`, nunca o corpo bruto. Todo o `form_data` é dado pessoal (texto livre pode ter endereço ou CPF de terceiros): nunca logar nem "só a descrição".
- Zod: nunca ligar `reportInput` (as issues não podem carregar o valor digitado).
- Logger estruturado com tipo de campos permitidos (`order_id`, `status`, `template_id`, `duration_ms`...), para que `formData`/`email` não compilem como campo de log.
- Segredo `TURNSTILE_SECRET_KEY` (chave de teste local).
- Testes da API com fakes: dados inválidos, Turnstile recusado, token errado, sucesso.
**Conceito:** nunca confiar no cliente; respostas que não revelam existência de recursos. 🔒

### T09. API: prévia com marca d'água · P
**Objetivo:** `GET /api/orders/current/preview` (token no `Authorization: Bearer`, como na T08) devolve o PDF com marca d'água.
**Feito quando:**
- Só funciona com token válido; cabeçalhos `Content-Type`, `Content-Disposition: inline`, `Cache-Control: no-store`.
- Prévia nunca é salva no R2 (gerada sob demanda).
- **Antes:** decidir o formato da prévia (`architecture.md` seção 11: PDF com texto padrão cortado, HTML ou aceitar o risco). A marca d'água num PDF entregue é removível.
- Turnstile + rate limit e cache curto na prévia (gerar PDF custa ~3 a 15 ms de CPU). Log de erro só com `err.name` (a mensagem do pdf-lib pode conter o caractere digitado).
- `Referrer-Policy: no-referrer` se o token for no path.
- `Content-Disposition` com `meta.id` (ex.: `recibo.pdf`), nunca o nome da pessoa (vale também para a T14).
- Mudanças futuras na allowlist de texto precisam de teste com `form_data` de pedidos antigos: `generate` revalida, e um pedido pago não pode parar de gerar.
- Testes: token errado → 404; PDF retornado tem marca d'água.
**Conceito:** cabeçalhos de cache para conteúdo privado. 🔒

### T10. Protótipo das telas · P
**Objetivo:** decidir o visual antes de codar o front (item em aberto).
**Feito quando:**
- Protótipo de: página inicial, página do documento com formulário, prévia, tela do Pix (QR Code + aguardando), tela de download.
- Direção visual decidida: cores, tipografia, tom de voz. Mobile primeiro.
- Nome provisório do site escolhido (o domínio pode esperar a T21).
**Conceito:** validar o design antes de investir em código.

### T11. Front: página do recibo e formulário gerado · G
**Objetivo:** a pessoa preenche o recibo no navegador e vê a prévia.
**Feito quando:**
- Layout base Astro com o visual da T10; página `/recibo` estática (`prerender = true`) com texto de SEO ("modelo de recibo").
- Ilha React que monta o formulário a partir do schema/metadados do template, com máscaras (CPF, CEP, dinheiro) e as mesmas mensagens de erro do servidor.
- Widget do Turnstile; envio cria o pedido e abre a prévia.
- Acessível (rótulos, foco, erros anunciados) e funcionando bem no celular.
- Testes de unidade do gerador de formulário.
**Dependências novas:** nenhuma prevista (máscaras simples feitas à mão). Se surgir necessidade, justificar aqui.
- Página `/pedido`: lê o token do fragmento (`#<token>`), guarda em memória e tira da barra com `history.replaceState`; `Referrer-Policy: no-referrer` e **nenhum script de terceiros** (analytics lê `location.href` com o fragmento).
- Widget do Turnstile com `action: 'create_order'`; o servidor passa a conferir `action` e `hostname` (lista em variável de ambiente) na resposta do siteverify.
- Formulário avisa a coleta e o prazo de guarda antes de enviar (link para a política de privacidade).
**Conceito:** ilhas (*islands architecture*); acessibilidade de formulários.

---

## M4. Pagamento e entrega

### T12. Gateway Pix: escolha e checkout · G
**Objetivo:** decidir o gateway e gerar a cobrança Pix em sandbox.
**Feito quando:**
- Comparativo Mercado Pago × Asaas (taxa por Pix, sandbox, qualidade do webhook e da assinatura, documentação, exigências de cadastro) anotado em `architecture.md` e decisão tomada.
- Implementação de `PaymentProvider` em `src/infra/payments/` (chamadas HTTP com `fetch`, sem SDK se possível).
- `POST /api/orders/:token/checkout`: cria a cobrança, grava em `payments` (`pending`), pedido vai para `awaiting_payment`, devolve QR Code e copia-e-cola. Chamada repetida reaproveita a cobrança pendente; se o Pix venceu, cria outra sem mudar o status (o checkout aceita `draft` ou `awaiting_payment`).
- `createPixCharge` com `idempotencyKey`; `description` sem dados pessoais; validade do Pix em horas (bem menor que os 30 dias de retenção).
- Tela do Pix com QR Code, botão copiar e prazo.
- Testes com gateway falso; teste manual no sandbox.
**Conceito:** isolar fornecedores atrás de interfaces; idempotência do lado do cliente. 🔒

### T13. Webhook de pagamento · M
**Objetivo:** confirmar o pagamento do jeito certo. É a tarefa mais crítica do projeto.
**Feito quando:**
- `POST /api/webhooks/pix` valida a assinatura (comparação em tempo constante), **consulta o status na API do gateway**, confere o valor com `price_cents` e só então marca `paid`.
- Idempotente: o mesmo `provider_ref` processado duas vezes não faz nada na segunda (garantido pela restrição UNIQUE + transação).
- O pagamento é achado pelo `provider_ref` que nós gravamos no checkout (nunca por id de pedido vindo do corpo); libera só se `chargeConfirmsPayment` for `true` e então chama `confirmPayment`.
- `order_not_payable` (ex.: pedido `expired`): log `error` para estorno manual. `unknown_payment` (cobrança paga que não está em `payments`) e `payment_not_pending` (`failed`/`refunded` pago depois): log `error`; decidir aqui se `failed → paid` libera o documento.
- Responde rápido ao gateway; o trabalho pesado (gerar PDF) vai para `waitUntil`.
- Logs JSON do evento sem dados pessoais.
- Testes: assinatura inválida, valor divergente, status não pago na API, webhook duplicado, webhook fora de ordem, sucesso.
**Conceito:** webhooks, assinaturas HMAC, idempotência, *at-least-once delivery*. 🔒

### T14. Entrega: PDF final e download · M
**Objetivo:** após o pagamento, gerar o PDF final e liberar o download.
**Feito quando:**
- Ao virar `paid`: gera o PDF sem marca d'água com a `template_version` do pedido, salva no R2 com chave não adivinhável (`pdf/<uuid aleatório>`, não o id do pedido), status `delivered`.
- `GET /api/orders/:token/download` só funciona em `delivered`; `Content-Disposition: attachment`; `Cache-Control: no-store`.
- Se a geração falhar, o pedido fica `paid` e pode ser regerado (rota de retry ou no próximo acesso), sem cobrar de novo.
- Tela consulta o status a cada poucos segundos e libera "Baixar".
- Testes do fluxo `paid → delivered`, de falha na geração e de acesso negado antes do pagamento.
**Conceito:** tolerância a falhas; "a pessoa pagou e não recebeu" é o pior erro possível. 🔒

### T15. E-mail com o link · P
**Objetivo:** mandar o link de download por e-mail.
**Feito quando:**
- `Mailer` implementado com a API HTTP do Resend via `fetch`; segredo `RESEND_API_KEY`.
- E-mail simples em texto + HTML, com o link (com token) e sem dados do documento.
- Falha no e-mail não impede o download; fica logada.
- Domínio de envio verificado no Resend (SPF/DKIM) quando o domínio existir (T21); até lá, remetente de teste.
- Testes com `Mailer` falso.
**Dependências novas:** nenhuma (API HTTP direta, sem o SDK do Resend).
**Conceito:** entregabilidade de e-mail (SPF, DKIM). 🔒

---

## M5. Lançamento

### T16. Templates: contrato de aluguel, declaração de residência e prestação de serviços · G (3 × P/M)
**Objetivo:** os outros três documentos, cada um só com uma pasta nova em `src/templates/` e uma página.
**Feito quando:**
- Os três templates com schema, render, meta, página de SEO e testes, sem alterar o núcleo (se precisar, é sinal de falha no desenho da T05).
- Texto de cada modelo baseado em fontes confiáveis e revisado pelo Theo (de preferência também por alguém da área jurídica antes do lançamento).
- Cada um pode virar um commit/PR separado.
- Decidir aqui (não antes: YAGNI) se precisamos de campos condicionais (PF/PJ) e de seções no formulário ("Locador", "Locatário", "Imóvel"). Primeiro tentar `cpfOrCnpjField` + rótulo "Nome / Razão social"; se não bastar, acrescentar `showWhen` e `section` aos metadados dos campos (T05).
**Conceito:** a prova do *open/closed*: documento novo sem mexer no núcleo.

### T17. LGPD: limpeza automática e páginas legais · M
**Objetivo:** cumprir o que prometemos sobre dados pessoais.
**Feito quando:**
- Cron diário apaga `form_data`, e-mail e o PDF no R2 dos pedidos vencidos (30 dias), mantendo só dados anônimos para métricas (status, template, valor, datas). Processa em lotes.
- Pedidos `draft` abandonados expiram antes (ex.: 7 dias).
- Páginas: política de privacidade, termos de uso e aviso jurídico, ligadas no rodapé e no formulário.
- Ordem: apaga o PDF no R2 primeiro e só depois `erasePersonalData` (falha no R2 → tenta de novo no dia seguinte, sem PDF órfão).
- Testes com relógio falso: o que vence é apagado, o que não vence fica, o PDF some do R2; falha no R2 mantém o `pdf_key`.
- Prazo menor para pedidos não pagos: `draft`/`awaiting_payment` apagam o `form_data` em ~48 h; 30 dias só para pedidos pagos. A política de privacidade diz os prazos e que o IP vai para a Cloudflare no Turnstile.
**Conceito:** minimização de dados e retenção. 🔒

### T18. Endurecimento de segurança · M
**Objetivo:** fechar o perímetro antes do lançamento.
**Feito quando:**
- Cabeçalhos em todas as respostas: CSP, `X-Content-Type-Options`, `Referrer-Policy: no-referrer` (protege o token na URL), `frame-ancestors 'none'`.
- Regra de rate limiting da Cloudflare em `/api/orders`, `/api/orders/*/checkout` e `/api/health` (público e toca D1/R2: risco de custo).
- Conferir o checklist de deploy de `architecture.md` (seção 8): buckets R2 privados e regra de ciclo de vida.
- `npm audit` limpo em produção; `allowScripts` revisado.
- Revisão completa do `security-reviewer` no projeto inteiro, achados corrigidos.
- Rate limit cobrindo `/api/orders*` inteiro, inclusive `/api/orders/current` (cada token com formato válido custa uma leitura no D1), antes do primeiro deploy público.
- Em produção, recusar as chaves de teste do Turnstile (`1x…AA`, `2x…AA`, `3x…AA`) como se o segredo faltasse (500 + log).
**Conceito:** defesa em profundidade. 🔒

### T19. Observabilidade e funil · P
**Objetivo:** saber se está funcionando e se está vendendo.
**Feito quando:**
- Logger JSON único (`level`, `event`, `order_id`, `duration_ms`) usado em toda a API, com teste garantindo que não vaza campos pessoais.
- Alerta: pedido `paid` sem virar `delivered` em 5 min (consulta no cron + e-mail para o Theo).
- Consulta SQL do funil (criados → prévia → checkout → pagos → entregues, por dia) em `docs/`.
**Conceito:** observabilidade; métricas de negócio vs. técnicas.

### T20. Testes ponta a ponta · M
**Objetivo:** provar o fluxo completo automaticamente.
**Feito quando:**
- Playwright configurado; e2e do recibo: preencher → prévia → Pix (sandbox) → download → conferir o PDF.
- Roda no CI contra o staging depois de cada deploy.
- Um e2e por documento (pode ser só até a prévia nos outros três).
**Dependências novas:** `@playwright/test` (dev; e2e já previsto na arquitetura).
**Conceito:** pirâmide de testes; e2e só para o caminho crítico.

### T21. Produção e lançamento · M
**Objetivo:** MVP no ar.
**Feito quando:**
- Nome e domínio `.com.br` comprados e apontados para a Cloudflare.
- Ambiente de produção com D1, R2 e segredos próprios; gateway em modo produção; Resend com domínio verificado.
- CI: deploy de produção por tag/release, só com staging verde; migrations antes do deploy; rollback testado (`wrangler rollback`).
- Decisão de preço (entre R$ 9,90 e R$ 19,90) e de plano Workers (gratuito ou Paid, pela medição da T06).
- Checklist de lançamento: compra real com Pix de verdade nos 4 documentos, e-mail recebido, limpeza LGPD agendada, monitor ativo, páginas legais publicadas.
**Conceito:** deploy reproduzível e reversível. 🔒

---

## Fora do MVP (já previsto na arquitetura)
Contas e assinatura para corretores · geração em lote · cartão de crédito · fila para gerar PDF · HTML→PDF com Browser Rendering · novos documentos.

## Decisões que este backlog agenda
| Decisão | Tarefa |
|---|---|
| Plano Workers gratuito ou Paid | T06 (medição) → T21 |
| Visual e nome provisório | T10 |
| Gateway Pix | T12 |
| Preço por documento e domínio | T21 |
