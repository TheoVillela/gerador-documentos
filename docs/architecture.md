# Arquitetura — Gerador de documentos

> Etapa 2 da skill `novo-projeto`. Status: **APROVADA em 02/12/2026**.
> Base: `docs/ideia.md`.

## 1. Visão geral

Um site onde a pessoa escolhe um documento, preenche um formulário, vê uma prévia com marca d'água, paga com Pix e baixa o PDF. Não precisa de conta: o pedido é identificado por um link secreto, que também chega por e-mail.

Tudo roda na **Cloudflare**, num modelo **serverless**: não existe um servidor ligado 24h. O código "acorda" a cada requisição, roda perto do usuário e dorme de novo. Isso significa custo quase zero sem tráfego e nenhum sistema operacional para atualizar.

```mermaid
flowchart LR
    U[Usuário no navegador] -->|páginas e formulário| W[Worker: site + API<br/>Astro + Hono]
    W -->|pedidos e pagamentos| D1[(D1<br/>banco SQL)]
    W -->|PDFs gerados| R2[(R2<br/>arquivos)]
    W -->|cria cobrança Pix| G[Gateway Pix]
    G -->|webhook: pago| W
    W -->|link de download| E[Serviço de e-mail]
    C[Cron diário] -->|apaga dados vencidos| W
    T[Turnstile<br/>anti-bot] -.-> W
```

### O fluxo de um pedido, passo a passo
1. A pessoa abre `/recibo` (uma página estática, rápida e boa para o Google).
2. Preenche o formulário. A validação roda no navegador e é repetida no servidor.
3. `POST /api/orders` cria o pedido com status `draft` e devolve um token secreto.
4. `GET /api/orders/current/preview` (token no cabeçalho `Authorization: Bearer`) gera o PDF **com marca d'água** e trechos bloqueados.
5. `POST /api/orders/current/checkout` (token no `Authorization: Bearer`) cria a cobrança Pix no gateway e mostra o QR Code. O status vai para `awaiting_payment`.
6. A pessoa paga. O gateway chama o nosso **webhook**, nós conferimos a assinatura e consultamos o gateway para confirmar. O status vai para `paid`.
7. Geramos o PDF final, salvamos no R2 e enviamos o link por e-mail. O status vai para `delivered`.
8. Enquanto isso, a tela do usuário consulta o status a cada poucos segundos e libera o botão "Baixar".
9. Depois de 30 dias, um cron apaga os dados pessoais e o PDF (LGPD).

> 💡 **Conceito: nunca confie no navegador para dizer que pagou.** Quem confirma o pagamento é o webhook do gateway, servidor com servidor. A tela só *pergunta* o status.

## 2. Stack escolhida

| Camada | Escolha | Por quê | Alternativa descartada |
|---|---|---|---|
| Linguagem | **TypeScript** em tudo | Um só idioma no front e no back, com tipos compartilhados. | Python no back: duas linguagens para manter e sem suporte de primeira classe nos Workers. |
| Front-end | **Astro** + ilhas **React** para os formulários | As páginas saem em HTML puro, muito rápidas e ótimas para SEO ("modelo de recibo" é uma busca enorme). O React só entra onde há interação. | Next.js: mais pesado e com mais atrito para rodar na Cloudflare. Seria overkill para 4 páginas e um formulário. |
| API | **Hono** rodando em **Cloudflare Workers** | Um framework minúsculo, feito para Workers, com roteamento parecido com o do Express. | Express em VPS: exige cuidar de servidor, SO, PM2 e Nginx. Vale aprender depois, mas não agora. |
| Validação | **Zod** | O mesmo schema valida o formulário no navegador e na API, e gera os tipos. | Validação manual: duplicada e propensa a erro. |
| Banco | **Cloudflare D1** (SQLite) + **Drizzle ORM** | Banco SQL de verdade, grátis até 5 GB, com migrations versionadas. | Postgres (Neon/Supabase): é ótimo, mas seria outro fornecedor e outra conta. Fica no radar para quando crescer. |
| Arquivos | **Cloudflare R2** | Guarda os PDFs. 10 GB grátis e sem custo de download. | Guardar o PDF no banco: deixa o banco pesado e caro. |
| PDF | **pdf-lib** (JS puro) | Roda dentro do Worker, sem navegador headless. | HTML→PDF com Browser Rendering: o visual fica mais fácil, mas é mais lento, mais caro e tem mais peças. Fica para a v2, se precisar. |
| Pagamento | Gateway Pix com API e webhook (**Mercado Pago** ou **Asaas**, decidido na tarefa de pagamento) | Os dois têm Pix via API e sandbox. Fica atrás de uma interface `PaymentProvider`, então dá para trocar depois. | Pix "manual" (chave + comprovante): não dá para automatizar e é aberto a fraude. |
| E-mail | **Resend** (plano gratuito) | API simples e SDK em TypeScript. | SMTP próprio: problema de entregabilidade e spam. |
| Anti-bot | **Cloudflare Turnstile** | Captcha invisível e grátis. Protege a criação de pedidos e o gateway. | reCAPTCHA: mais invasivo e de outro fornecedor. |
| Testes | **Vitest** (unidade e integração, com o runtime real dos Workers) + **Playwright** (e2e) | Seu terreno de QA. O Playwright cobre o fluxo completo com o Pix em sandbox. | Jest: funciona, mas o Vitest integra melhor com Workers e Vite. |
| CI/CD | **GitHub Actions** → `wrangler deploy` | Cada push roda lint e testes; o merge na `main` faz deploy. | Deploy manual: esquece de rodar teste e não é reprodutível. |

### Custo estimado por mês
| Item | Custo |
|---|---|
| Workers, D1, R2 e Turnstile no plano gratuito | R$ 0 |
| **Workers Paid** (recomendado no lançamento, ver nota) | ~US$ 5 |
| Domínio `.com.br` | ~R$ 40/ano |
| Taxa do Pix por venda | ~1% ou uma taxa fixa por transação, conforme o gateway (a confirmar) |
| Resend | R$ 0 no plano gratuito |

> ⚠️ **Nota:** no plano gratuito, cada requisição tem **10 ms de CPU**. Gerar PDF pode passar disso. Desenvolvemos no gratuito e medimos. Se estourar, o plano de US$ 5 resolve (com 30 milhões de ms de CPU por mês). É uma boa lição de produção: **medir antes de pagar**.

## 3. Modelo de dados

```mermaid
erDiagram
    ORDERS ||--o{ PAYMENTS : "tem"
    ORDERS {
        text id PK "uuid"
        text token_hash "hash do link secreto"
        text template_id "ex.: recibo"
        int  template_version "versão do modelo usada"
        text form_data "JSON com os campos preenchidos"
        text email
        int  price_cents
        text status "draft | awaiting_payment | paid | delivered | expired"
        text pdf_key "caminho no R2"
        int  created_at
        int  expires_at "para o cron de LGPD"
    }
    PAYMENTS {
        text id PK
        text order_id FK
        text provider "mercadopago | asaas"
        text provider_ref "id da cobrança no gateway"
        text method "pix"
        int  amount_cents
        text status "pending | paid | failed | refunded"
        int  paid_at
    }
```

**Decisões que preparam o crescimento:**
- **`orders` separado de `payments`.** O pedido não sabe *como* foi pago. Quando a assinatura chegar, entram `customers` e `subscriptions`, e um pedido de assinante simplesmente não gera `payment` avulso. Nada do que existe precisa mudar.
- **`template_id` + `template_version`.** Se você corrigir o texto do contrato amanhã, os pedidos antigos continuam apontando para a versão que a pessoa realmente comprou.
- **Guardamos só o hash do token, nunca o token puro.** Se o banco vazar, ninguém consegue abrir os pedidos dos outros. É a mesma ideia de guardar senha.

## 4. Templates: como adicionar um documento novo

Cada documento é uma pasta, e o núcleo do sistema não conhece nenhum documento específico:

```
src/templates/
  recibo/
    schema.ts     ← campos + validação (Zod) + rótulos do formulário
    render.ts     ← desenha o PDF a partir dos dados validados
    meta.ts       ← nome, preço, slug da página, versão
  contrato-aluguel/
  declaracao-residencia/
  prestacao-servicos/
  index.ts        ← registro: lista os templates disponíveis
```

O formulário é **gerado a partir do schema**: adicionar um documento novo = criar a pasta + uma linha no registro. Nenhuma rota, tabela ou tela nova.

> 💡 **Conceito: separar o que muda muito (documentos) do que quase nunca muda (pedido, pagamento, entrega).** Em arquitetura isso se chama *open/closed principle*: aberto para extensão, fechado para modificação.

## 5. Estrutura do código

Um repositório só, com um Worker que serve o site e a API:

```
gerador-documentos/
  src/
    worker.ts         ← entrada do Worker: /api/* → Hono, resto → Astro, cron → scheduled()
    pages/            ← páginas Astro (/, /recibo, /contrato-aluguel...)
    components/       ← formulário React gerado pelo schema
    api/              ← rotas Hono (/api/orders, /api/webhooks/pix...)
    domain/           ← regras de negócio puras (sem Cloudflare): fácil de testar
      orders.ts
      payments/       ← interface PaymentProvider + implementações
      pdf/            ← helpers de pdf-lib, marca d'água
    templates/
    infra/            ← implementações Cloudflare (D1, R2, Resend, gateway)
    db/               ← schema Drizzle + migrations
  tests/
    unit/  integration/  e2e/
  docs/
  wrangler.jsonc      ← configuração da Cloudflare (bindings D1, R2, cron, ambientes)
```

> 💡 **Conceito: a pasta `domain/` não importa nada da Cloudflare.** Se um dia você migrar para uma VPS ou para a AWS, só reescreve as "bordas" (rotas, banco, storage). Isso é a ideia central de *hexagonal / ports and adapters*. Essa regra é **verificada pelo ESLint** (`no-restricted-imports` em `src/domain/**`).

## 6. Segurança e LGPD

| Risco | Proteção |
|---|---|
| Webhook falso dizendo "pago" | Validar a assinatura do webhook **e** consultar o status direto na API do gateway antes de liberar. |
| Webhook duplicado | **Idempotência**: processar cada `provider_ref` uma vez só. |
| Alguém adivinhar o link de outro pedido | Token aleatório de 32 bytes; só o hash fica no banco. |
| Bots criando pedidos ou cobranças em massa | Turnstile + rate limiting no Worker (Workers Rate Limiting, por IP e por pedido; #18) + regra de rate limit/WAF na zona quando houver domínio. |
| Dados inválidos ou maliciosos no formulário | Zod no servidor, limites de tamanho e escape de todo texto que vai para o PDF. |
| Segredos vazando | Chaves em `wrangler secret`, nunca no código; `.dev.vars` no `.gitignore`. |
| Dados pessoais (CPF, endereço) | Coletar só o necessário, **não logar `form_data`**, apagar dados e PDF após 30 dias (cron), política de privacidade e termos de uso no site. |
| Documento usado como se fosse assinado por advogado | Aviso claro: "modelo de documento, não substitui orientação jurídica". |

## 7. Ambientes e deploy

| Ambiente | Onde | Gateway |
|---|---|---|
| Local | `npm run dev` (Astro + `workerd`; D1 e R2 simulados na sua máquina) | Sandbox |
| Staging | Worker separado na Cloudflare (`env.staging` no `wrangler.jsonc`), com D1, R2 e secrets próprios. Deploy automático a cada merge na `main`. Os e2e do Playwright rodam aqui. | Sandbox |
| Produção | Deploy por tag/release, depois do staging verde | Produção |

Cada ambiente tem o seu banco, o seu bucket e as suas chaves. Nada é compartilhado entre staging e produção.

O ambiente é escolhido **no build** (`CLOUDFLARE_ENV=staging npm run build`), porque o plugin Vite da Cloudflare gera um `dist/server/wrangler.json` já resolvido para aquele ambiente. O deploy usa esse arquivo: `wrangler deploy --config dist/server/wrangler.json`.

Migrations do D1 rodam no pipeline antes do deploy. Rollback = `wrangler rollback` para a versão anterior.

## 7.1 Portabilidade (sair da Cloudflare no futuro)
Hono e Astro rodam em Node, Bun, Vercel ou VPS. O R2 é compatível com a API do S3. O ponto de atenção é o D1 (SQLite): migrar para Postgres exige adaptar schema e consultas.
**Regra:** todo acesso a banco, storage, e-mail e pagamento passa por interfaces em `domain/` (`OrderRepository`, `FileStorage`, `Mailer`, `PaymentProvider`). As implementações da Cloudflare ficam em `src/infra/`. Trocar de provedor = reescrever só `infra/`.

## 7.2 Responsabilidade compartilhada de segurança
- **Cloudflare cuida de:** DDoS, HTTPS/TLS, firewall de rede, patches do runtime e do servidor.
- **Nós cuidamos de:** validação de entrada, autorização de acesso aos PDFs, confirmação de pagamento via webhook, secrets, rate limiting da aplicação, LGPD.

## 8. Observabilidade

- **Logs estruturados em JSON** (`level`, `event`, `order_id`, `duration_ms`), **sem dados pessoais**. Lidos no painel *Workers Logs* da Cloudflare (`observability.enabled` no `wrangler.jsonc`).
- **`GET /api/health`**: verifica o D1 (`SELECT 1`) e o R2 (`head`, operação barata) com timeout de 3 s cada, e responde `200` ou `503 { failed: [...] }`, sem detalhes do erro. Um monitor externo gratuito (ex.: UptimeRobot) chama a cada 5 min e te avisa se cair. Por ser público e tocar D1/R2, entra na regra de rate limiting (T18).

### Checklist de deploy (conferir no painel, pois não está no repositório)
- Buckets R2 (produção e staging): **Public access r2.dev desligado, nenhum Custom Domain, sem CORS**. O PDF só sai pelo Worker, com token.
- Regra de ciclo de vida nos buckets R2: apagar objetos com mais de 31 dias (rede de segurança da limpeza LGPD).
- **`TURNSTILE_ALLOWED_HOSTNAMES`** de staging e de produção no `wrangler.jsonc` (hoje vazias = todo captcha recusado) e **`SITE_URL`** (https) de cada ambiente.
- **`ENVIRONMENT`** vem do `wrangler.jsonc` (`production` no topo, `staging` no env): conferir no painel do Worker (Settings → Variables) que ninguém sobrescreveu.
- **Regra de rate limiting/WAF na zona** (quando houver domínio próprio): pega antes do Worker (não gasta invocação) e cobre também as páginas estáticas. Sugestão inicial: caminho `/api/` por IP, bem acima dos limites do Worker, só contra inundação; o ajuste fino fica no Worker (#18). No plano Free da zona: **1 regra**, expressão só por caminho, contagem por IP, período e bloqueio de **10 s** (ex.: 100 requisições em 10 s); docs: https://developers.cloudflare.com/waf/rate-limiting-rules/ (lidas em 05/12/2026).
- **HSTS:** conferir no navegador (`Strict-Transport-Security` nas páginas e na API) depois do primeiro deploy com domínio; `preload` só depois de decidir (ver seção 10).
- **Rate limiting do Worker:** conferir no staging que os bindings `RATE_LIMIT_*` existem (o 429 aparece ao estourar) e que nenhum log `rate_limit.limiter_failed` aparece.
- **Mercado Pago no staging com aplicação (ou usuário de teste) separada da de produção:** na Orders API o token de teste também começa com `APP_USR`, então o código não distingue os ambientes pelo formato; a separação é de conta/aplicação, e só a credencial de teste entra no staging.
- **`CLOUDFLARE_API_TOKEN` (GitHub) com escopo mínimo:** só Workers Scripts (editar), D1 e R2 da conta; sem permissão de zona inteira nem de conta além disso.
- **GitHub environment `staging` com proteção:** deploy só a partir da `main` (Deployment branches), segredos e variáveis do staging só nesse environment.
- **HSTS `includeSubDomains`:** todo subdomínio do domínio de produção precisa servir HTTPS antes do primeiro deploy (o navegador recusa HTTP em todos por um ano).
- **Workers Logs guarda o IP de quem acessa (dado pessoal).** No staging, conferir o que entra nos logs de invocação (o `Authorization` aparece redigido?) e decidir: `observability.logs.invocation_logs: false` no `wrangler.jsonc` (ficam só os nossos logs JSON) **ou** citar o registro de IP e o prazo de retenção na `/privacidade`.
- **Alerta de volume para `rate_limit.hit`:** muitos 429 seguidos = ataque ou limite apertado demais.
- **Alertas** a criar quando houver observabilidade com alerta (Workers Logs + notificação, ou serviço externo), um por evento: ver a lista "Eventos que pedem alerta" na seção 10 (#18).
- **Métricas de negócio** numa consulta SQL simples: pedidos criados, pagos e entregues por dia (é o seu funil de conversão).
- **Alertas** (v1.1): e-mail quando um pagamento confirmado não gerar PDF em 5 min (o pior erro possível: a pessoa pagou e não recebeu).

## 9. Fora do MVP (mas com espaço reservado)
- Contas de usuário e assinatura mensal (corretores).
- Novos documentos (só templates).
- Cartão de crédito (nova implementação de `PaymentProvider`).
- Fila (Cloudflare Queues) para gerar PDF em segundo plano, se o volume pedir.
- HTML→PDF com Browser Rendering, se o layout ficar complexo demais para o pdf-lib.

## 10. Decisões tomadas
- Front com **Astro** mantido (Next.js considerado por empregabilidade e descartado; o aprendizado de componentes React nas ilhas e de TypeScript transfere).
- Tudo na Cloudflare, com 3 ambientes: local, staging e produção.
- **Setup (02/12/2026), versões:** Astro 7, `@astrojs/cloudflare` 14, Hono 4, Zod 4, Wrangler 4, TypeScript 6, Vitest 4 (o 5 já existe; reavaliar a atualização quando for conveniente), ESLint 10. Node 24 / npm 11.
- **Entrada própria do Worker (`src/worker.ts`)** em vez do `src/fetch.ts` do Astro 7: `/api/*` vai direto para o Hono e o resto para o handler do Astro. Assim a API é testável sozinha (`api.request(...)`) e o mesmo arquivo exporta o `scheduled()` do cron, que o handler padrão do Astro não tem.
- **`output: 'server'`** no Astro: com tudo estático, o adapter gera um deploy só de arquivos e descarta o Worker (e com ele a API e o cron). Páginas de SEO usam `export const prerender = true`.
- **Testes de integração com `getPlatformProxy()` do wrangler, e não com `@cloudflare/vitest-pool-workers` (T01, 02/12/2026).** A versão mais nova do pool-workers (0.23.0, out/2026) fixa wrangler 4.124 e um miniflare *alpha* de agosto, o que trazia vulnerabilidades altas (undici, sharp) e uma segunda cópia do runtime. O `getPlatformProxy()` dá um D1 de verdade (SQLite no workerd local, em memória) sem dependência nova. **Limitação:** só os bindings rodam no workerd; o código do teste roda no Node e fala com o D1 por um proxy. Por isso `src/infra` não deve usar módulos `node:*`. Se precisarmos testar o Worker inteiro no runtime real, reavaliamos o pool-workers.
- **Override do esbuild no drizzle-kit (T01):** o `drizzle-kit` 0.31 traz o `@esbuild-kit` (descontinuado) com esbuild 0.18, que tem um alerta de segurança. O `overrides` no `package.json` força esbuild ^0.25.12 nesse caminho. Remover quando o drizzle-kit 1.0 sair da fase RC.
- **Hash do token com SHA-256 puro, sem salt nem pepper (T02).** Salt e hash lento (bcrypt/argon2) servem para senhas, que têm pouca entropia. Um token de 256 bits aleatórios não tem dicionário, então SHA-256 já é irreversível. Um HMAC com segredo só protegeria contra quem consegue *escrever* no banco; não vale a complexidade no MVP.
- **Portas com um método por transição (T02).** Em vez de um `updateStatus(from, to)` genérico, o `OrderRepository` tem `markAwaitingPayment` e `markDelivered`, e só `PaymentRepository.confirmPayment` (atômico com o pagamento) leva o pedido a `paid`. Assim não existe caminho para "pago" sem pagamento confirmado. Os tipos do Drizzle se chamam `OrderRow`/`PaymentRow`; os do domínio, `Order`/`Payment`.
- **Campos e templates (T05).** Cada campo (`cpfField`, `moneyField`...) traz juntos os metadados do formulário e o schema Zod; `defineTemplate` monta o schema do documento a partir dos campos (com `check` para regras entre campos) e o núcleo só chama `generate`, que valida antes de desenhar. Valores em centavos (inteiros); datas em texto `AAAA-MM-DD`.
- **CNPJ alfanumérico (T05).** Desde julho de 2026 a Receita emite CNPJ com letras nas 12 primeiras posições. O validador já aceita os dois formatos.
- **Texto livre em allowlist explícita (T05, reduzida na T06).** ASCII + letras do Latin-1 + Œ œ Š š Ÿ Ž ž + pontuação tipográfica comum (“ ” ‘ ’ – — • º ª ° §). É exatamente o que a codificação WinAnsi das fontes padrão desenha: o teste `tests/unit/domain/pdf/glyphs.test.ts` varre todos os caracteres aceitos contra as fontes. **Trade-off:** nomes com letras do Leste Europeu (Ł, ő, ş, č) são recusados; para o público brasileiro é aceitável. Se virar problema, a saída é fonte TTF embutida (fontkit). Texto colado é limpo antes de validar (NBSP, tabulação, invisíveis, reticências).
- **PDF com as fontes padrão do PDF (Times), sem fonte embutida (T06).** O backlog previa TTF com subset via `@pdf-lib/fontkit`. As fontes padrão já cobrem o português (WinAnsi), não precisam de arquivo de fonte, deixam o PDF menor (~2 KB uma página) e gastam menos CPU. Uma dependência a menos.
- **pdf-lib 1.17.1 fixado e contido (T06).** Sem release desde 2021 (estável, 0 alertas no `npm audit`, sem scripts de instalação). Mitigações: versão exata; o ESLint só permite importar `pdf-lib` em `src/domain/pdf` (trocar de motor mexe numa pasta); **nunca** usar `PDFDocument.load` com arquivo de usuário (o parser é a parte mais exposta). Se precisar de correção: `@cantoo/pdf-lib` é um fork mantido com a mesma API. Ficar em `src/domain` é aceitável: é JS puro, sem I/O nem Cloudflare.
- **CPU do PDF medida (T06, 03/12/2026, Node 26 local: mesmo V8 do Worker, mas não é o `workerd`).** Média por PDF, com o isolate já quente: recibo de 1 página 1,3 ms (final) e 2,7 ms (prévia); contrato denso de ~4 páginas 8,9 ms (final) e 13 ms (prévia, a marca d'água custa ~1 ms por página). **Primeira execução a frio: 60 a 80 ms** (descompressão das métricas das fontes + JIT). Conclusão: o recibo cabe nos 10 ms do plano gratuito com o isolate quente, mas a primeira requisição de cada isolate e os contratos longos passam. **Para produção, conte com o Workers Paid (US$ 5/mês)**; confirmar os números no painel do staging (T04). A quebra de linha foi otimizada (busca binária no número de palavras por linha) depois de o perfil mostrar 60% do tempo medindo texto.
- **Teto de páginas no motor (T06).** `MAX_PAGES = 12`: passou disso, `PdfTooLongError`. Uma entrada patológica falha rápido em vez de estourar a CPU. Cada template precisa de um teste de "pior entrada" (todos os campos no máximo) que prove que cabe no teto: um PDF pago que nunca gera é o pior erro possível.
- **Datas do PDF vêm do `Clock` (T06).** `PDFDocument.create({ updateMetadata: false })` e `createdAt` explícito: nada de `new Date()` escondido, e o mesmo pedido gera os mesmos bytes (bom para testes).
- **Recibo (T07).** Sem limite "até hoje" na data (recibo de aluguel costuma ser feito antes do pagamento). Quem recebe com CNPJ assina no plural ("Recebemos", "firmamos"), escolha consciente mesmo para MEI. O texto usa "referente ao pagamento de …" para não depender do gênero da descrição (evita "referente a taxa", que pediria crase). Formatação de valores em um lugar só (`formatBrl` em `src/domain/format`), sem `toLocaleString`, que depende do ICU do runtime.
- **`RenderOptions.createdAt` (T07).** Quem gera o PDF passa a data (do `Clock`); o template nunca chama `new Date()`.
- **Token do pedido nunca na URL (T08).** O link da tela leva o token no fragmento (`/pedido#<token>`): o navegador não envia o fragmento ao servidor nem no `Referer`. A API recebe `Authorization: Bearer <token>`, que não entra nos logs de requisição do Workers (conferir no staging). Por isso as rotas são `/api/orders/current/...`, e não `/api/orders/:token`.
- **E-mail só no checkout (T08).** Criar o pedido não pede e-mail: quem vê a prévia e desiste não deixa e-mail guardado.
- **Criação de pedido (T08):** template → formulário → captcha → gravação. O formulário é validado antes do captcha porque o token do Turnstile é de uso único (cada erro de digitação gastaria um); as regras são públicas, então isso não revela nada. O captcha falha fechado: Cloudflare fora do ar vira 503 `captcha_unavailable` com `Retry-After`. O `form_data` gravado é a saída do schema (normalizada), nunca o corpo bruto.
- **Contrato de erro da API (T08):** `{ error: '<codigo>' }`; formulário inválido devolve 422 com `fields: [{ path, message }]` só de campos conhecidos (o nome de uma chave desconhecida nunca volta). Template desconhecido é 422 (a rota existe; o problema é um valor do corpo).
- **Logger tipado (`src/infra/log.ts`, T08).** Lista fechada de campos (`event`, `order_id`, `template_id`, `error`...): `formData` ou `email` nem compilam como campo de log. Erro sempre como `err.name`, nunca a mensagem.
- **Segredos declarados no `wrangler.jsonc` (`secrets.required`, T08).** O tipo `Env` sai do arquivo de configuração, não do `.dev.vars` local (que o CI não tem).
- **Prévia do documento (T09, 03/12/2026).** Formato: PDF com trechos bloqueados (`PdfBuilder.locked`). O conteúdo bloqueado **nunca é desenhado** (não está no arquivo, nem escondido); no lugar vai uma caixa de altura fixa, para a prévia não revelar o tamanho do texto (por isso o layout depois da caixa é aproximado). Gerada sob demanda a cada pedido e **nunca guardada no R2** (barata de gerar; guardar só aumentaria o que a LGPD manda apagar). Sem Turnstile na prévia: o token já prova que o pedido é da pessoa; em troca, **rate limit é obrigatório antes de produção** (#18). Pedido `paid`/`delivered` continua vendo a prévia (não faz mal; a #14 pode redirecionar para o download). Falha na geração vira 500 `preview_failed` com `order_id` no log; falha do banco vai para o tratador global. O recibo v1 final ficou congelado por snapshot estrutural (texto, posição, fonte) + hash dos bytes. **Para os contratos:** bloquear mais que a assinatura (ex.: as cláusulas padrão depois da 1ª), senão a prévia já entrega o documento.
- **Sessões do Astro desligadas (`session: false`) e `imageService: 'passthrough'`**: evita criar um KV `SESSION` e um binding de Cloudflare Images que não usamos.
- **Contrato de aluguel, declaração de residência e prestação de serviços (T16, 03/12/2026).**
  - Cada documento mora em `src/templates/<id>` (`schema.ts`, `render.ts`, `meta.ts`, `index.ts`) e entra no registro com uma linha. O que é comum a vários documentos fica em `src/templates/shared/`: `contract.ts` (qualificação das partes, testemunhas e o desenho padrão de contrato com cláusulas) e `text.ts` (pontuação de texto digitado, em tempo linear: sem regex com backtracking aninhado sobre entrada do usuário).
  - **Regra do `shared/`:** se um snapshot de caracterização quebrar por causa de uma mudança no `shared/`, suba a `meta.version` de cada documento afetado e mantenha a versão antiga registrada (pedido antigo gera o PDF da versão que comprou). Os três documentos novos seguem na v1 porque nenhum foi vendido ainda.
  - **Regras entre campos no `check` do template, não em `showWhen` no formulário.** Ex.: na prestação de serviços, o pagamento mensal exige o dia do vencimento, a parcela única exige a data e o pagamento por etapa exige as condições; no aluguel, a caução exige quantos aluguéis. O vencimento de outra forma de pagamento (ou a caução fora da caução) é recusado, em vez de ignorado, para a pessoa não achar que ele vale. Campos condicionais na tela ficam para quando o front pedir; o núcleo não mudou.
  - **Teto de 20 linhas na descrição do serviço** pelo `check` (sem ele, 1.000 caracteres com uma quebra de linha a cada letra estourariam o teto de páginas do PDF).
  - **Nenhum dado de terceiro é coletado (LGPD: o mínimo).** Fiador, cônjuge do fiador e testemunhas têm linhas em branco para preencher à mão; o endereço do locatário e o das partes da prestação de serviços não são pedidos.
  - As páginas de SEO de cada documento ficaram para o front (#11 e seguintes): ainda não existe layout para elas.
- **Front do formulário e da prévia (#11, 03/12/2026).**
  - **Páginas estáticas a partir do registro:** `src/pages/[doc].astro` faz `getStaticPaths` sobre `templates.list()` (documento novo ganha página sem tocar no núcleo; id que colide com `pedido`/`privacidade`/`api` derruba o build). Home, `/pedido` e `/privacidade` (provisória) também são estáticas.
  - **Mesmo schema no navegador e no servidor:** `buildTemplateSchema(fields, check)` (em `src/domain/validation/fields.ts`) é usado pelo `defineTemplate` e pela ilha React, que carrega só os `schema.ts` por `import.meta.glob` (um chunk por documento; render e pdf-lib nunca vão para o bundle, com teste que segue os imports). Os erros por campo saem da mesma função (`src/domain/validation/field-errors.ts`) nos dois lados. Lógica do formulário sem DOM em `src/components/form/*.ts` (máscaras, dinheiro, conversão para o `formData`, erros), testada em unidade.
  - **Fontes auto-hospedadas:** Fonts API do Astro (provider Google) baixa Manrope e Instrument Serif **no build** e serve de `/_astro/fonts`. O navegador nunca fala com o Google; sem dependência nova.
  - **CSP em duas camadas:** o Astro (`security.csp`) gera um `<meta>` por página com `default-src 'self'` e os **hashes** dos scripts e estilos inline que ele mesmo injeta (ilhas, fontes); um `_headers` fixo não acompanharia esses hashes. Por página (`Base.astro`, prop `csp`): `challenges.cloudflare.com` em `script-src`/`frame-src` só nas páginas de formulário; `frame-src blob:` só no `/pedido` (a prévia usa só `<iframe>`); `object-src 'none'` em todas; nas demais, `frame-src 'none'`. O que o `<meta>` não suporta vai no `public/_headers` (todas as páginas estáticas): `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`. No `npm run dev` o Astro não aplica a CSP; conferir no build/staging.
  - **Turnstile com ação e hostname:** o widget declara `action: 'create_order'` (`src/domain/captcha-actions.ts`, compartilhado) e o servidor confere `success`, `action` e `hostname` contra `TURNSTILE_ALLOWED_HOSTNAMES` (vars do `wrangler.jsonc`, por ambiente, separadas por vírgula). **Lista vazia = todo captcha recusado** (falha fechada, log `captcha.misconfigured`). Produção e staging estão com a lista **vazia de propósito** até existir domínio/conta: preencher antes do deploy. A chave secreta de **teste** da Cloudflare responde `hostname: "example.com"` e **sem `action`** (conferido em 03/12/2026); por isso o dev usa `TURNSTILE_ALLOWED_HOSTNAMES=example.com` no `.dev.vars`, e a falta de `action` só é aceita quando a resposta traz `metadata.result_with_testing_key: true` (com chave de teste, qualquer token de teste passa de qualquer jeito; com chave real, `action` é obrigatória).
  - **Site key pública por `astro:env`:** `PUBLIC_TURNSTILE_SITE_KEY` (client, public), com padrão = chave de teste que sempre passa (`1x00000000000000000000AA`). Ela entra no bundle **no build**: staging e produção precisam definir a chave real na variável de ambiente do build (CI), não no `wrangler secret`. **Trava:** com `CLOUDFLARE_ENV` definido, o `astro.config.mjs` quebra o build se a chave faltar ou for a de teste. O CI de staging lê `vars.PUBLIC_TURNSTILE_SITE_KEY`: **ação do dono, junto com o staging (T04):** criar essa variável no environment `staging` do GitHub (Settings → Environments → staging → Variables), com a site key real do Turnstile.
  - **Ordem do `<meta>` da CSP:** o Astro injeta o `<meta http-equiv>` no ponto de cabeçalho dele, depois do que o `<Font>` escreve (o `<style>` do `@font-face` e os `preload`); não há como posicioná-lo antes pelo layout. Uma CSP por `<meta>` só vale para o que vem depois dela, então esses poucos elementos ficam fora. Risco aceito: são gerados no build, sem entrada do usuário, e apontam só para `/_astro/fonts` do próprio site. Os scripts e o resto do `<head>`/`<body>` ficam depois do `<meta>`.
  - **/pedido:** o script lê o token do fragmento, valida o formato, guarda só numa variável de módulo e tira da barra com `history.replaceState`; a API recebe o token só no `Authorization`. A prévia (PDF) vira um `blob:` local num `<iframe>`, com link "Abrir prévia em tela cheia" para o celular (iOS não mostra PDF em iframe direito). Recarregar a página perde o pedido (aceito: o link por e-mail vem com o pagamento). **Risco local aceito:** mesmo com o `replaceState`, o endereço `/pedido#<token>` pode ficar no histórico global do navegador (e na sincronização do navegador); quem usa o mesmo aparelho/conta do navegador consegue abrir o pedido. O fragmento continua sem ir para servidor, logs ou `Referer`.
- **Limpeza LGPD (#17, 03/12/2026).**
  - **Dois prazos, decididos no domínio** (`src/domain/orders.ts`): pedido não pago (`draft`/`awaiting_payment`) perde `form_data` e e-mail **48 h** depois da criação (`UNPAID_RETENTION_HOURS`); pedido pago (`paid`/`delivered`) perde dados e PDF em **30 dias** (`expires_at`). `retentionDeadline`/`isExpired` são a regra única: resumo, prévia (e o download, quando existir) e o cron usam o mesmo critério; o SQL do `listExpired` repete a regra e o teste de integração confere os limites. Quem vê a prévia e desiste não deixa dado por um mês. A validade do Pix (#12) tem de ser bem menor que 48 h. O resumo (`GET /api/orders/current`) devolve em `expiresAt` o prazo real (48 h se não pago).
  - **Ordem R2 → D1:** o cron apaga o PDF no R2 primeiro e só depois chama `erasePersonalData`. Na ordem inversa, uma falha no R2 deixaria um PDF órfão sem nenhuma referência para apagá-lo. Falha no R2 → o pedido fica com o `pdf_key` e a próxima execução do cron tenta de novo.
  - **Compare-and-set em `status` e `pdf_key`** no `erasePersonalData` (os valores lidos no `listExpired`): se o Pix for confirmado entre a leitura e o apagamento (`awaiting_payment → paid`), ou a entrega gravar um PDF, o apagamento não acontece e o pedido é reavaliado na próxima execução. Sem isso, um pedido recém-pago seria apagado.
  - **Lotes paginados por id** (`listExpired(now, limit, afterId)`, `ORDER BY id`): um pedido que falhou não volta no lote seguinte da mesma execução, então não há laço infinito nem fila presa atrás de falhas. O que sobra do teto fica para a próxima execução. Trade-off: com o teto atingido, a ordem por id (UUID aleatório) não prioriza os mais antigos; aceito no volume do MVP.
  - **Cron de hora em hora** (`"0 * * * *"` em produção e staging): os prazos de 48 h e 30 dias são cumpridos com no máximo ~1 h de atraso (a política de privacidade diz isso). Uma execução diária deixaria dado até 24 h além do prometido.
  - **Orçamento de consultas por execução** (`src/scheduled.ts`). O D1 limita as consultas por invocação do Worker a **50 no Workers Free e 1000 no Paid** ("Queries per Worker invocation", docs do D1, conferido em 03/12/2026); R2 + D1 também contam em "Subrequests to internal services" (1.000 no Free). Cada lote custa 1 SELECT + 1 UPDATE por pedido, então N lotes de B custam no máximo N × (B + 1). Padrão: 40 pedidos (4 lotes de 10) = 44 consultas, que cabe no Free; 24 execuções por dia = até 960 pedidos/dia. Override por `PURGE_MAX_ORDERS_PER_RUN` (vars do wrangler, inteiro de 1 a 900; 900 = 990 consultas, só no Paid). Valor inválido → padrão + log `cron.purge_config_invalid`. Execução que para no teto com o último lote cheio loga `warn` `cron.purge_capped` (fila acumulando: subir o orçamento ou investigar o volume).
  - **Sem índice novo:** o `EXPLAIN QUERY PLAN` mostra só a chave primária (ordem por id, com o filtro aplicado linha a linha). As linhas anônimas ficam para sempre, então a varredura cresce com o tempo. Quando o volume crescer: índice parcial em `id` `WHERE form_data IS NOT NULL OR email IS NOT NULL OR pdf_key IS NOT NULL` (só os pedidos que ainda têm dado), com migration do Drizzle.
  - **Defesa em profundidade:** o `listExpired` também pega `status = 'expired'` que ainda tenha dado (igual ao `isExpired`). Não deveria existir, mas se existir é limpo.
  - **Fica só o anônimo:** status, template, versão, valor e datas.
  - **`token_hash` fica.** É SHA-256 de um token aleatório de 256 bits: não identifica ninguém sozinho e não abre nada sem o token. Mantê-lo deixa o link antigo responder "expirado" (e não o 404 de link errado) e garante que um token novo nunca colida com um pedido apagado.
  - **`payments` fica.** É o registro financeiro (valor, data, código da cobrança no gateway, status), sem dado do pagador; precisa ficar pelo prazo das obrigações legais e fiscais e para tratar estorno de Pix que chega depois da limpeza.
  - **Cron em `src/scheduled.ts`** (fora do `worker.ts` para testar sem o handler do Astro): monta só banco, R2 e relógio (`buildPurgeDeps` em `src/api/deps.ts`), roda com `ctx.waitUntil` e loga `cron.purge_done` (contagens), `cron.purge_failed` (`order_id`, `stage` = `storage`/`database`, nome do erro), `cron.purge_capped` e `cron.purge_crashed` (relança para a execução aparecer como falha no painel).
  - **Páginas legais provisórias:** `/privacidade` e `/termos` (com o aviso jurídico em `#aviso-juridico`), com `[CONTROLADOR]` e `[E-MAIL DE CONTATO]` visíveis até a revisão jurídica (#21). Operadores (e-mail e gateway Pix) descritos de forma genérica até a #12/#15.
- **Gateway Pix e checkout (#12, 04/12/2026).**
  - **Comparativo (pesquisa de 03/12/2026):** Mercado Pago cobra ~0,99% por Pix no checkout online (fontes de comparação; **conferir no simulador da conta**), ~R$ 0,10 num documento de R$ 9,90. Asaas cobra R$ 1,99 fixo por Pix (R$ 0,99 na promoção), 10% a 20% de um documento de R$ 9,90. Webhook: Mercado Pago assina com HMAC (`x-signature` com `ts`, chave secreta da aplicação); Asaas manda um token estático no cabeçalho (sem assinatura do corpo). Sandbox: o do Asaas é mais fácil (confirma pagamento à mão); o do Mercado Pago tem simulação de Pix limitada (a order com `payer.first_name: "APRO"` é aprovada automaticamente). Os dois aceitam pessoa física. Detalhes e fontes na issue #12.
  - **Decisão do dono (03/12/2026): Mercado Pago**, pela taxa percentual (a taxa fixa do Asaas come de 5% a 20% da receita com ticket de R$ 9,90 a R$ 19,90) e pelo webhook assinado. O sandbox mais limitado é compensado pelo gateway falso nos testes e por um teste manual de centavos em produção antes do lançamento. Em qualquer gateway a regra é a mesma: o webhook é só um aviso; `paid` só depois de consultar a cobrança na API (valor = `price_cents`), com idempotência por `provider_ref`.
  - **Orders API (`POST /v1/orders`, `GET /v1/orders/{id}`), não a Payments API (`/v1/payments`):** a documentação diz que a Payments API "não receberá novas funcionalidades" e recomenda a Orders API para integrações novas. Adaptador em `src/infra/payments/mercadopago.ts`, com `fetch` puro (sem SDK: uma dependência a menos e controle do que vai para o log). Corpo: `type: online`, `processing_mode: automatic`, `external_reference` = id do pedido, valores em texto decimal (`"9.90"`), `payer.email`, pagamento `pix`/`bank_transfer` com `expiration_time: PT30M`. `X-Idempotency-Key` em toda criação. Erro do gateway vira `PaymentProviderError` (código + status HTTP); o corpo da resposta nunca é lido nem logado (pode repetir o e-mail).
  - **Mapeamento de status conservador** (`mapStatus`): `refunded` → `refunded`; `cancelled`/`expired`/`failed`/`rejected` → `failed`; order `processed` ou pagamento `processed`/`approved` → `paid`; qualquer outro → `pending`. Valor: `paid_amount` se vier, senão o `amount` do pagamento; `total_amount` diferente do pagamento = resposta inválida. **Conferir os nomes no sandbox.** `verifyWebhook` foi implementado na #13 (ver abaixo).
  - **Validade do Pix: 30 min** (`PIX_EXPIRATION_MINUTES`), bem abaixo das 48 h de retenção do pedido não pago. Pix novo só se o pedido ainda vive por toda a validade + 5 min (senão `404`): ninguém paga um Pix de um pedido que a limpeza apaga no meio do caminho. **`date_of_expiration` depois de agora + 30 min (+ 1 min de tolerância de relógio) é recusado** (`invalid_response` → 502): um Pix que sobrevive ao pedido recebe dinheiro sem documento para entregar.
  - **Checkout (`POST /api/orders/current/checkout`):** e-mail (Zod, 254, domínio em minúsculas) → pedido (vencido ou apagado = 404; `paid`/`delivered` = 409) → Turnstile (`action: 'checkout'`) → reaproveita a cobrança `pending` cujo Pix ainda vale por mais de 2 min (sem chamar o gateway) ou cria outra. Corpo validado antes do captcha (token de uso único); captcha antes do gateway (robô não gera cobrança). O checkout nunca leva a `paid`.
  - **`draft → awaiting_payment` ANTES de chamar o gateway:** um Pix que exista sempre encontra o pedido pronto para o webhook confirmar. Se o gateway falhar, o pedido fica `awaiting_payment` sem cobrança, o que é inofensivo (o checkout aceita `awaiting_payment` e a limpeza trata igual a `draft`).
  - **Clique duplo / corrida:** a chave de idempotência é `<orderId>:<n>`, com n = cobranças já gravadas do pedido. Duas requisições simultâneas leem o mesmo n, mandam a mesma chave e recebem do gateway a MESMA cobrança; a gravação usa `INSERT ... ON CONFLICT (provider_ref) DO NOTHING` (`createIfNew`), e a segunda relê o que a primeira gravou. Pix vencido → n + 1 → cobrança nova, sem mudar o status. Falha de rede depois de o gateway criar a cobrança → a nova tentativa repete a mesma chave e recebe a mesma cobrança. **Cobrança morta devolvida pela chave:** se o gateway guardar a chave por mais tempo que o Pix (ex.: a resposta se perdeu num timeout e a pessoa voltou 30 min depois), a mesma chave devolve uma order antiga. Por isso o vencimento, sem `date_of_expiration`, é contado do `created_date` da order (não de agora), e o checkout que recebe um Pix com 2 min ou menos de vida grava essa cobrança (o n avança; se alguém pagá-la, o webhook a reconhece) e tenta UMA vez com n + 1; morta de novo → 502 (`expired_charge` no log). **Conferir no sandbox:** como o Mercado Pago responde à mesma chave com corpo diferente (ex.: e-mail corrigido entre duas tentativas): devolve a order antiga, recusa (4xx → 502 aqui) ou cria outra.
  - **E-mail:** gravado no pedido só depois do sucesso (checkout que falhou não guarda e-mail), com compare-and-set em `draft`/`awaiting_payment` (`saveCheckoutEmail`: nunca devolve um e-mail a um pedido já apagado). Vai ao Mercado Pago (`payer.email` é obrigatório); `/privacidade` cita o Mercado Pago como operador. Nunca em log.
  - **`payments` ganhou `pix_copy_paste`, `pix_qr_png_base64` e `pix_expires_at`** (migration `0001_payment_pix_details`, colunas anuláveis), para devolver a mesma cobrança sem chamar o gateway. **Não são dados pessoais** (o BR Code traz o recebedor, o valor e o id da transação; nada de quem paga), então a limpeza LGPD não mexe neles. O QR em base64 tem poucos KB por cobrança; se o volume crescer, dá para apagá-lo depois que o Pix vence.
  - **Segredo `MERCADOPAGO_ACCESS_TOKEN`** em `secrets.required` (produção e staging; staging usa o token de **teste**). Sem ele, só o checkout falha (500 + log), na primeira chamada ao gateway; as outras rotas seguem.
  - **Turnstile no `/pedido`:** a regra "nenhum script de terceiros" no `/pedido` existia para nada ler o token da página. O script do Turnstile é da **Cloudflare, que já opera toda a infraestrutura e termina o TLS** (já vê tudo que passa pelo site): não é um terceiro novo. Mesmo assim, ele só é carregado quando a pessoa clica em "Pagar com Pix", depois do `replaceState` (o token já saiu da URL), e a CSP libera `challenges.cloudflare.com` só no `/pedido` (modo `order` do `Base.astro`: `frame-src blob:` + Turnstile) e nas páginas de documento. O QR é um `data:image/png;base64,...`; o `img-src 'self' data:` global já aceita. Defesa em camadas da CSP do `/pedido`: `connect-src 'self'`, `img-src 'self' data:`, `form-action 'self'` e scripts só do próprio site (com hashes) e de `challenges.cloudflare.com`; mesmo um script comprometido só conseguiria mandar dados para a própria Cloudflare (que já opera o site), não para um servidor qualquer.
  - **Tela do Pix:** QR, copia e cola com "Copiar" (Clipboard API; sem ela, seleciona o texto), prazo em hora absoluta (o quadro `role="status"` só muda quando o estado muda, para o leitor de tela não anunciar a cada 5 s) e consulta do `GET /api/orders/current` a cada 5 s. Para quando a aba fica oculta (volta conferindo na hora), 2 min depois do vencimento (quem pagou no último minuto ainda vê a confirmação) ou em 400 consultas. Pix vencido: some o código e aparece "Gerar novo Pix". `paid`/`delivered` → "Pagamento confirmado" (o download é a #14). Quando o Pix vence e o bloco do código some, o foco vai para "Gerar novo Pix" (só na transição). A tela paga diz "Recebemos o seu Pix. Estamos preparando o seu documento."; o botão de download vem na #14. Log `checkout.rejected` leva `order_id` quando o pedido foi achado (409, captcha), nunca no 422/404.
- **Webhook de pagamento (#13, 04/12/2026).**
  - **Assinatura `x-signature`** (`src/infra/payments/mercadopago-webhook.ts`), pelo validador do SDK oficial Node (a seção da documentação não está legível por inteiro): `ts=<segundos>,v1=<hex>`; manifest `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (par ausente omitido); HMAC-SHA256 com `MERCADOPAGO_WEBHOOK_SECRET`. O `data.id` vem da query string. Recusa sem exceção: sem `data.id` (ou fora do formato de id de order), cabeçalho malformado, `v1` que não é hex de 64, `ts` fora de ±5 min do relógio, `x-request-id` acima de 256 caracteres. Sem o segredo, recusa tudo (as outras rotas seguem). Toda recusa vira 401 + log `warn` `webhook.invalid_signature` com o motivo em `error` (`bad_format`, `stale_ts`, `bad_hmac` ou `secret_missing`), nunca os valores recebidos.
  - **Tempo constante com `crypto.subtle.verify('HMAC', ...)`**, e não `timingSafeEqual` nem comparação à mão: o runtime recalcula e compara internamente (BoringSSL no workerd, `timingSafeEqual` no Node), e o mesmo código roda nos testes (o `crypto.subtle.timingSafeEqual` só existe no workerd).
  - **CONFERIR NO SANDBOX (checklist que bloqueia o deploy em produção):** (1) variante única do manifest: `data.id` como vem ou em minúsculas (hoje aceitamos as duas; as duas exigem o segredo; manter só a certa); (2) `ts` em segundos; (3) se o REENVIO do gateway traz `ts` e assinatura novos (se repetir o `ts` original, a janela de 5 min recusaria os reenvios: alargar `SIGNATURE_TOLERANCE_MS`; replay é inofensivo, porque só dispara uma consulta à API e o processamento é idempotente); (4) nome e lugar do tópico (`order`/`orders`, query `type`/`topic` e/ou corpo); (5) os status reais de order paga (`mapStatus`); (6) se `paid_amount` vem na order paga (senão o valor conferido é o `amount` do pagamento); (7) se o `data.id` da query tem a mesma caixa do `id` que gravamos (senão o pagamento não é achado e o aviso fica em 503). **Produção só depois deste checklist.**
  - **A assinatura não cobre o corpo.** O corpo só filtra o tópico (precisa de pelo menos um `type`/`topic` e todos de order; ausente ou divergente → 200 ignorado, log `warn` `webhook.unknown_topic` com o tópico só se casar com `^[a-z_.]{1,32}$`, senão `invalid`; `none` se não veio). `warn` porque, se o tópico real não for o esperado, nenhum pagamento confirmaria. O id processado é sempre o `data.id` assinado.
  - **Rota `POST /api/webhooks/pix`** (`src/api/webhooks.ts`): corpo até 16 KB lido como texto, sem Turnstile nem CORS, resposta só `{ ok: true }` ou `{ error }`. Assinatura inválida → 401 + log `warn` sem nada da requisição.
  - **Caso de uso `handlePaymentWebhook`:** pagamento pelo `providerRef` gravado (não existe → 503, o gateway reenvia: cobre o aviso que chega antes do checkout gravar; antes, consulta `getCharge` com o id assinado: se a cobrança estiver PAGA, log `error` `payment.orphan_paid` para estorno manual, ainda 503; se o gateway falhar, fica o `warn` `webhook.payment_not_found`) → já `paid`? `already_processed` sem consultar o gateway (o MP repete avisos) → `getCharge` (falha → 503) → não pago → 200 → `chargeConfirmsPayment` falso → 200 + log `error` `webhook.amount_mismatch` → `confirmPayment` atômico (`confirmed` → log `payment.confirmed`; `order_not_payable` → log `error` `payment.refund_required`; `payment_not_pending` → log `error`; `price_mismatch` → log `error` `payment.price_mismatch`; `unknown_payment` → 503 + log `error`). Erro que não é do gateway (ex.: Access Token ausente) → 500, e o gateway reenvia.
  - **Idempotência:** o `confirmPayment` do D1 é um `batch` (transação) com compare-and-set em `status = 'pending'`; cinco avisos simultâneos confirmam uma vez só (teste de integração no D1 real).
  - **Valor conferido nos dois elos.** `payments.amount_cents` é uma cópia do `orders.price_cents` feita no checkout. O caso de uso confere valor pago (API) = `payments.amount_cents` (`chargeConfirmsPayment`), e o `confirmPayment` do D1 só libera o pedido se `payments.amount_cents = orders.price_cents` (subconsulta correlacionada no mesmo `UPDATE`). Divergência (só com bug ou dado mexido): o pagamento fica `paid` (o dinheiro entrou), o pedido não é liberado e o resultado `price_mismatch` gera log `error` para estorno manual.
  - **Nunca grava `failed`** (Pix vencido continua `pending`); `refunded` não libera. Nada do pagador que a API devolve é lido para o domínio, gravado ou logado.
  - **Logs** ganharam `payment_id` e `provider_ref` (id da cobrança no gateway: não é dado pessoal nem segredo; serve para o estorno manual no painel).
- **Entrega: PDF final e download (#14, 04/12/2026).**
  - **Caso de uso `deliverOrder`** (`src/domain/use-cases/deliver-order.ts`, só portas): age só em pedido `paid` acessível; `delivered` devolve o pedido (idempotente). Gera com a `template_version` gravada (`preview: false`, `createdAt` = momento da entrega), grava no R2 e chama `markDelivered` (compare-and-set `paid → delivered`). Falha na geração, no R2 ou no banco: o pedido continua `paid` e o resultado diz a etapa (`generate`, `storage`, `database`); nada é cobrado de novo.
  - **Chave do PDF `pdf/<uuid aleatório>`** (`crypto.randomUUID()`, injetável nos testes), nunca o id do pedido: quem souber um id (log, painel) não deduz a chave. A chave nunca sai da API (nem em cabeçalho).
  - **Corrida webhook × download:** os dois podem gerar ao mesmo tempo; quem perde o compare-and-set apaga o PDF que acabou de gravar e relê o pedido (devolve o PDF de quem ganhou). Resultado: um PDF por pedido e nenhum órfão (o cron LGPD só apaga o que está em `pdf_key`). Falha do banco no `markDelivered` também apaga o objeto gravado. Se o pedido mudou no meio (ex.: a limpeza LGPD apagou os dados), o resultado é `order_changed` (não uma falha de storage) e o PDF também é apagado. Em qualquer um desses caminhos, se o apagamento falhar, o resultado sinaliza `orphanCleanupFailed` e a rota (download ou webhook) loga `error` `delivery.orphan_pdf` só com `order_id` (a chave nunca vai para log); a regra de ciclo de vida do bucket (31 dias, seção 8) é a rede de segurança.
  - **Gatilho 1, webhook com `waitUntil`:** no resultado `confirmed`, a rota chama `executionCtx.waitUntil(deliverAndLog(...))` (`src/api/delivery.ts`) e responde 200 na hora. A entrega nunca muda o status HTTP do webhook nem lança para fora: qualquer erro vira log `error` `delivery.failed` com `order_id`, etapa e nome do erro. Sem `ExecutionContext` (só em `api.request` nos testes), a rota espera a entrega antes de responder: nada se perde e o teste é determinístico. Só `confirmed` dispara (aviso repetido não gera outro PDF). Antes de gerar sai o log `info` `delivery.started` (só `order_id`): se o Worker morrer no meio, sobra um `started` sem `order.delivered` nem `delivery.failed`.
  - **Orçamento de CPU do `waitUntil`:** a geração do PDF roda no `waitUntil` e conta no limite de CPU da mesma invocação do webhook (Workers Free: 10 ms, pouco para um contrato a frio; ver a medição da T06). Depende do **Workers Paid** ou, se crescer, de mover a entrega para uma **fila** (Cloudflare Queues) com retry próprio. **No staging, conferir nos logs da rota do webhook se aparece "Exceeded CPU"** (e `delivery.started` sem par). Enquanto isso, a entrega perdida não perde o pedido: o download gera na hora.
  - **Gatilho 2, retry no download:** `GET /api/orders/current/download` (Bearer). Token ausente/errado, vencido, apagado ou não pago (`draft`/`awaiting_payment`) → o mesmo 404 `not_found`. `paid` → tenta entregar ali mesmo; falha no storage, no banco ou pedido mudando → 503 `delivery_pending` + `Retry-After: 10` (passageiro); falha na **geração** → 500 `delivery_failed` sem `Retry-After` (permanente: o mesmo dado com o mesmo template falha de novo). `delivered` → lê o R2 direto pela `pdf_key` (sem passar pela entrega); objeto ausente → 500 `internal_error` + log `download.file_missing`. 200: `application/pdf`, `attachment; filename="<documento>.pdf"` (nunca o nome da pessoa; o `templateId` só entra se casar com `^[a-z0-9-]{1,64}$`, senão `documento.pdf`), `no-store`, `nosniff`. Logs `order.delivered` e `order.downloaded` só com ids.
  - **Regra de acesso única `isAccessible(order, now)`** (`src/domain/orders.ts`: não vencido e com `formData`), usada pela prévia, pela entrega e pelo download.
  - **Tela:** `paid`/`delivered` vão direto para a entrega (sem prévia). `delivered` → "Seu documento está pronto." com "Baixar PDF" e o prazo real (`expiresAt` do resumo, "Disponível para download até dd/mm/aaaa às hh:mm"). `paid` → "Preparando o seu documento..." consultando o resumo a cada 3 s (primeira consulta imediata; pausa com a aba oculta; teto de 10 consultas, ~30 s). No teto, a tela continua em "Preparando" e mostra ali o botão "Baixar PDF" (o download gera se faltar); "Seu documento está pronto." só com `delivered` ou depois de um download que deu certo. Erro `delivery_failed` ou 3 falhas seguidas no download → mensagem pedindo para escrever ao suporte, com o placeholder `[E-MAIL DE CONTATO]` das páginas legais (preencher na #21). O botão faz `fetch` com Bearer → `blob:` local → link temporário com `download` (revogado 60 s depois). O nome do arquivo só é aceito no formato `<slug>.pdf`. Texto de "enviamos o link por e-mail": ver #15 abaixo.
- **E-mail com o link (#15, 04/12/2026).**
  - **Problema:** no banco fica só o hash do token da aba, e o webhook (quando sabemos que o pagamento entrou) não recebe o token da pessoa. O servidor não tem o que mandar.
  - **Decisão: um segundo token, só para o link do e-mail.** No `confirmed` do webhook o servidor gera outro token (32 bytes, `crypto.getRandomValues`), grava só o SHA-256 em `orders.email_token_hash` (nulo, índice UNIQUE; migration `0002_order_email_token`) e manda `<SITE_URL>/pedido#<token>`. `findByTokenHash` aceita o hash da aba OU o do e-mail numa consulta só (`WHERE token_hash = ? OR email_token_hash = ?`): mesmo 404, sem diferença observável. O token da aba continua valendo; o do e-mail tem o mesmo prazo do pedido e some na limpeza LGPD (`erasePersonalData` zera `email_token_hash`).
  - **Alternativas descartadas:** guardar o token cifrado (o banco passaria a ter algo reversível, contra a regra "só o hash"); mandar o e-mail no checkout com o token da aba (e-mail para pedido não pago, e o site viraria um disparador de e-mail para qualquer endereço, só com o Turnstile no caminho).
  - **Um e-mail só por pedido:** `setEmailTokenHash` é compare-and-set (`WHERE email_token_hash IS NULL AND status IN ('paid','delivered')`) e roda ANTES do envio; quem perde não manda. Webhook repetido nem chega aqui (só `confirmed` dispara). Segunda trava: o Resend recebe `Idempotency-Key: order-link/<orderId>` (vale 24 h). Custo aceito: se o envio falhar depois de gravar, não há segunda tentativa (log `email.failed`; a pessoa tem a aba e o mesmo prazo). Reenvio fica para depois, se o log mostrar que precisa.
  - **Morte silenciosa (custo aceito):** se a invocação morrer entre gravar o hash e o Resend aceitar a mensagem, o pedido fica com `email_token_hash` gravado e nenhum e-mail, e ninguém tenta de novo. Não há log de falha (o código não chegou a rodar), por isso sai `email.started` (só `order_id`) antes de tudo: um `email.started` sem `email.sent`/`email.failed`/`email.skipped` no mesmo pedido é o sinal (mesmo padrão do `delivery.started`). Como o e-mail roda antes do PDF e gasta quase nada de CPU, a janela é pequena.
  - **Quando:** na mesma tarefa do `waitUntil` do webhook, ANTES de `deliverAndLog`. Motivo: a geração do PDF pode estourar a CPU e matar a invocação sem log; o e-mail custa quase nada e o link já funciona sem o PDF (o `/pedido` mostra "Preparando" e o download gera se faltar). Por isso o texto do e-mail diz "pagamento confirmado" e "seu documento fica disponível neste link", nunca "está pronto". `sendOrderLinkAndLog` (`src/api/order-link-email.ts`) nunca rejeita e não muda a resposta do webhook.
  - **Busca por token com preferência explícita:** `findByTokenHash` usa `ORDER BY (token_hash = ?) DESC` (com o `LIMIT 1` do `findFirst`): numa colisão (um hash igual ao `token_hash` de A e ao `email_token_hash` de B, só se o gerador repetir 256 bits), ganha sempre o dono do `token_hash`. O 404 não muda.
  - **Caso de uso `sendOrderLink`** (`src/domain/use-cases/send-order-link.ts`, só portas): pedido `paid`/`delivered`, acessível e com e-mail. Mensagem montada no domínio: assunto "Seu documento DocGen está pronto", texto + HTML com o link, o prazo real (`retentionDeadline`, em horário de Brasília) e o aviso de que o link é pessoal. Nenhum dado do documento nem nome; o HTML escapa tudo o que é interpolado.
  - **Adaptador `ResendMailer`** (`src/infra/email/resend.ts`): `fetch` puro (sem SDK), `POST https://api.resend.com/emails` com `from`, `to`, `subject`, `html`, `text`; Bearer; timeout de 8 s; erro tipado `EmailSendError` (`config`, `timeout`, `network`, `http_error` + status). O corpo da resposta nunca é lido nem logado.
  - **Config:** segredo `RESEND_API_KEY` em `secrets.required` (produção e staging); vars `SITE_URL` e `EMAIL_FROM` por ambiente. `SITE_URL` é validada ao montar as deps (`parseSiteUrl`: só a origem; https, ou http só em localhost); inválida não derruba nada, só desliga o e-mail (log `error` `email.skipped` `site_url_invalid` a cada envio pulado). Sem a chave (dev), o envio é pulado com `warn` `api_key_missing`. **Placeholders:** `SITE_URL` vazia em produção e staging até existir domínio/staging; `EMAIL_FROM` = `DocGen <onboarding@resend.dev>`, que só entrega para o e-mail da própria conta Resend: domínio verificado com SPF/DKIM antes do lançamento (#21).
  - **Logs:** `email.started` (info), `email.sent` (info), `email.failed` (error, código do erro e status HTTP), `email.skipped` (motivo). Só `order_id` e códigos: nunca destinatário, token, link ou resposta do Resend.
  - **Tela e textos:** a tela do Pix mostra "O link do documento vai para <e-mail>." depois de gerar o Pix, para quem digitou errado perceber antes de pagar (só no cliente, com o valor que o servidor aceitou). As telas "Preparando" e "pronto" não afirmam que o e-mail saiu (a tela não sabe): quando a aba conhece o e-mail (digitado no checkout desta sessão, só em memória), dizem "Também mandamos este link para <e-mail>." e pedem para baixar agora (se o e-mail não chegar, confira o spam; fechar a aba encerra o acesso); aberta pelo link do e-mail, não citam endereço, só pedem para baixar e guardar o arquivo.
  - **Privacidade:** o e-mail carrega um link de acesso ao documento válido até o fim do prazo do pedido (quem tiver o e-mail abre o documento). O Resend, como o Mercado Pago, guarda o e-mail do destinatário e o registro do envio pelos prazos próprios dele; a nossa limpeza de 30 dias não alcança esses dados. A `/privacidade` diz as duas coisas.
  - **Checklist de produção do e-mail (#21):** trocar `EMAIL_FROM` para um remetente do domínio verificado (SPF/DKIM); preencher `SITE_URL` (https) de produção e de staging; deixar desligado no Resend o rastreamento de cliques e de abertura (o rastreamento de cliques troca o link por um redirecionamento do Resend, que guarda a URL original, com o token no fragmento `#`); chaves de API separadas para staging e produção, cada uma com permissão só de "Sending access" (e, se possível, restrita ao domínio); 2FA na conta do Resend.
- **Endurecimento de segurança (#18, 05/12/2026).**
  - **Rate limiting no Worker com o binding Workers Rate Limiting** (`ratelimits` no `wrangler.jsonc`; docs lidas em 05/12/2026: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). O que a documentação diz: `namespace_id` é um inteiro (em texto) único **na conta** (dois bindings com o mesmo id dividem contadores, até entre Workers); `simple: { limit, period }` com `period` **só 10 ou 60 s**; API `env.X.limit({ key })` → `{ success }`; o limite é **aproximado e por local da Cloudflare** (cada data center conta separado; pode passar um pouco do limite numa rajada). Wrangler ≥ 4.36 (temos 4.170). No `wrangler dev` e no `getPlatformProxy` o Miniflare simula o binding (conferido no código do Miniflare e no teste de integração `tests/integration/rate-limit.test.ts`). A página não diz que é só do plano pago nem cobra à parte; **conferir no staging** que o deploy aceita os bindings no plano da conta.
  - **Por que no Worker e não só na zona:** a regra da zona (WAF) precisa de domínio próprio e só vê IP/caminho; o Worker vê o pedido (hash do token) e pode ter um limite por rota. As duas se somam: a da zona (quando existir) contra inundação, a do Worker como freio fino.
  - **Limites (por minuto, por chave, por local). Os números moram só no `wrangler.jsonc`** (é o que a Cloudflare lê); o código (`RATE_LIMITS` em `src/api/rate-limit.ts`) guarda só o nome e o tipo de chave de cada limitador. O teste `tests/unit/rate-limit-config.test.ts` confere um binding por nome, o período de 60 s e staging igual a produção. Mudou um número: mude o `wrangler.jsonc` (os dois ambientes) e esta tabela:

    | Rota | Limitador | Chave | Limite/min |
    |---|---|---|---|
    | `POST /api/orders` | `create_order_ip` | IP | 20 |
    | `GET /api/orders/current` | `order_read_ip` + `order_read_token` | IP / token | 300 / 60 |
    | `GET .../preview` e `.../download` | `order_pdf_ip` + `order_pdf_token` | IP / token | 60 / 20 |
    | `POST .../checkout` | `checkout_ip` + `checkout_token` | IP / token | 20 / 5 |
    | `POST /api/webhooks/pix` | `webhook_ip` | IP | 120 |
    | `GET /api/health` | `health_ip` | IP | 30 |

    **Um binding por limitador (9), não um por rota:** o limite por IP precisa ser folgado (CGNAT de operadora móvel e redes de empresa põem muita gente no mesmo IP; a própria documentação desaconselha IP como única chave) e o por pedido, apertado; um binding só tem um limite. **Prévia e download separados da consulta** (desvio do plano, que juntava as três): a tela consulta o status a cada 5 s (12/min) enquanto espera o Pix, e isso não pode gastar o orçamento de PDF (cada prévia/download pode gerar um PDF: amplificação de CPU). `namespace_id`: produção 1001–1009, staging 2001–2009 (contadores nunca se misturam).
  - **Chaves:** IP só do `cf-connecting-ip` (a Cloudflare põe e sobrescreve na borda; `x-forwarded-for` é ignorado); sem ele (só fora da Cloudflare), `ip:unknown`. **IPv4 inteiro; IPv6 pelo prefixo /64** (o provedor entrega um /64 por cliente: com a chave no /128, trocar o sufixo daria um balde novo a cada requisição); formas equivalentes (`::`, zeros à esquerda, maiúsculas) dão a mesma chave, e IPv4 mapeado (`::ffff:a.b.c.d`) conta como o IPv4. Pedido: `token:` + os 32 primeiros hex do SHA-256 do token (128 bits; nunca o token, nem o hash inteiro que está no banco). Token ausente ou mal formado: só o limitador de IP (a rota responde 404 de qualquer jeito).
  - **Ordem:** o limite roda antes do `bodyLimit` e do JSON: requisição barrada não custa a leitura do corpo, o captcha, o banco nem o gateway.
  - **Estourou:** 429 `{ error: 'rate_limited' }`, `Retry-After: 60`, `Cache-Control: no-store`; log `warn` `rate_limit.hit` com `component` = nome do limitador (sem IP, token nem hash). O Mercado Pago reenvia webhook que recebe 429.
  - **Fail-open:** limitador que lança, rejeita ou **não responde em 1 s** (`RATE_LIMITER_TIMEOUT_MS`; binding ausente, falha da Cloudflare) deixa passar, com log `error` `rate_limit.limiter_failed` (`component`, nome do erro). Motivo: o limite é freio de custo, não controle de acesso; derrubar o checkout por falha dele seria pior. Turnstile, assinatura do webhook e token continuam falhando fechado.
  - **Porta `RateLimiter` em `src/domain/ports.ts`** (ao lado do `CaptchaVerifier`): o domínio não a usa, mas assim `src/infra` só depende do domínio, nunca de `src/api`. Implementação `CloudflareRateLimiter` em `src/infra`, montada em `src/api/deps.ts`; o middleware em `src/api/rate-limit.ts`; fakes nos testes.
  - **Decisões conscientes (limites do desenho):**
    - O limite por token **não freia quem troca de token**: cada pedido novo é um balde novo. Quem freia esse caso é o limite por IP (/64 no IPv6) e o Turnstile na criação do pedido.
    - O token da aba e o token do link do e-mail (#15) são **baldes separados** (chaves de hashes diferentes): o mesmo pedido pode ter até o dobro do limite por token. Aceito: o e-mail só existe depois do pagamento.
    - `ip:unknown` é **um balde compartilhado só fora da borda** (dev, testes); na Cloudflare o `cf-connecting-ip` sempre vem.
    - O fail-open loga **um `error` por limitador que falhou, por requisição** (até 2 por requisição): se o binding cair, o volume de log sobe junto com o tráfego. Aceito: é exatamente o sinal que o alerta precisa.
  - **Cabeçalhos de segurança em toda resposta** (valores num lugar só: `src/security-headers.ts`; o teste confere que o `public/_headers` repete os mesmos). Todas as páginas são `prerender` (arquivos estáticos, que levam o `_headers`); pelo Worker passam só a API (Hono: `secureHeaders` com `X-Frame-Options: DENY`, mais `Permissions-Policy` e `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` postos à mão, porque a opção de CSP do `secureHeaders` sobrescreveria a `sandbox` do PDF) e o que não é arquivo (na prática, o 404 do Astro), que o `src/worker.ts` completa com os cabeçalhos das páginas **sem sobrescrever** os que a resposta já tem (o `_headers` não vale para resposta gerada pelo Worker).
    - **HSTS `max-age=31536000; includeSubDomains`, sem `preload`.** Entrar na lista de preload dos navegadores é quase irreversível (sair leva meses) e prende o domínio e todos os subdomínios a HTTPS para sempre. Decidir quando o domínio existir e cada subdomínio tiver HTTPS. Em `*.workers.dev` o HSTS não pesa (domínio da Cloudflare).
    - **`Permissions-Policy`** desliga o que o site não usa (câmera, microfone, localização, pagamento, USB, sensores, `browsing-topics`...). Ficam liberados de propósito: `clipboard-write` (botão "Copiar" do Pix), `fullscreen` (prévia) e os `private-state-token-*` (o Turnstile pode usá-los).
    - **PDF (prévia e download) com `Content-Security-Policy: sandbox`:** se um dia for aberto direto por URL, o visualizador roda sem script, formulário nem origem.
  - **Travas de ambiente (`ENVIRONMENT`).** Var no `wrangler.jsonc` (`production` no topo, `staging` no env); `development` só no `.dev.vars`. **Ausente ou desconhecida = `production`** (`src/infra/environment.ts`): esquecer a var nunca afrouxa as travas. Os adaptadores recebem o ambiente como opção obrigatória (o compilador obriga quem monta a decidir).
    - **Turnstile em produção:** as três chaves secretas de teste documentadas (`1x…AA`, `2x…AA`, `3x…AA`) contam como segredo ausente (erro de configuração → 500 + log `error` `config.test_credential`, sem chamar a Cloudflare); resposta com `metadata.result_with_testing_key === true` é recusada (log `error` `captcha.rejected`/`testing_key_result`), defesa em profundidade. Staging e dev aceitam as duas coisas.
    - **Mercado Pago em produção:** token com prefixo `TEST-` conta como ausente (500 + log `config.test_credential`; vale para o checkout e para a consulta do webhook, que relança e o gateway reenvia). **Só essa regra, num sentido:** a documentação de credenciais (lida em 05/12/2026, https://www.mercadopago.com.br/developers/pt/docs/your-integrations/credentials) diz que, nas integrações com Orders, "o Access Token de teste começa com o prefixo APP_USR", igual ao de produção. O prefixo não distingue teste de produção na Orders API, então **não dá para impedir o token de produção fora de produção pelo formato**: a proteção aí é processo (o `.dev.vars` e o staging só recebem a credencial do ambiente Teste do painel; staging e produção não compartilham segredos).
  - **Actions do CI fixadas por SHA + Dependabot.** `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1` (v7.0.1) e `actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` (v7.2.0), resolvidos pela API do GitHub em 05/12/2026 (tags leves, apontam direto para o commit; o `v7` apontava para os mesmos). Uma tag pode ser movida para outro código por quem controla o repositório da action; o SHA não, e o job de deploy tem o token da Cloudflare. O `.github/dependabot.yml` abre PRs semanais para `github-actions` e `npm`, **sem auto-merge** (cada PR passa pelo CI e por revisão; pacote com script de instalação novo continua barrado pelo `allowScripts`). É dependência de processo (roda no GitHub), não de runtime: nada entra no bundle nem no `package.json`.
  - **Dependências (05/12/2026):** `npm audit --omit=dev` e `npm audit` sem vulnerabilidades; `npm install-scripts ls`: nenhum pacote com script de instalação não revisado. O `allowScripts` aprova `esbuild@0.25.12`, `esbuild@0.28.2`, `workerd@1.20261123.1` e `workerd@1.20261129.1`, todos instalados hoje (nenhuma entrada sobrando).
  - **Eventos que pedem alerta** (a configurar quando houver observabilidade com alerta, #8/#21; hoje são só logs): `payment.refund_required`, `payment.orphan_paid`, `payment.price_mismatch`, `webhook.amount_mismatch`, `webhook.payment_not_pending`, `webhook.unknown_payment`, `webhook.unknown_topic`, `webhook.secret_missing` (aparece como `webhook.invalid_signature` com `error: secret_missing`), `delivery.orphan_pdf`, `download.file_missing`, `delivery.failed` repetido para o mesmo pedido, `email.skipped` com nível `error`, `config.test_credential`, `rate_limit.limiter_failed` e um volume anormal de `rate_limit.hit`.

- **Seções do formulário (#32, 05/12/2026).** `FieldMeta.group` é **só apresentação**: o schema Zod, o `check` e o `render` não o leem, então pôr, mudar ou tirar grupos **não sobe `template_version`** (um teste gera o PDF de cada template com e sem grupos e compara os bytes). Declaração por bloco, `...inGroup('Rótulo', [campos])`, em vez de uma opção `group` em cada campo: o rótulo é escrito uma vez, o schema mostra onde a seção começa e termina, e os helpers de campo não mudam. Regras: campos seguidos com o mesmo grupo formam uma seção; campo sem grupo fica solto; o mesmo grupo em dois trechos lança no `formSections` (as páginas são pré-renderizadas, então o build falha). Todas as seções na mesma página (`<fieldset>` + `<legend>` "Etapa N de M"), sem passos escondidos: menos cliques e o resumo de erros alcança qualquer campo. Valor por extenso no formulário usa o mesmo `amountInWords` do PDF; o anúncio ao leitor de tela espera 1 s sem digitar.

## 11. Em aberto (decidir junto)
- ~~**Gateway Pix:** Mercado Pago ou Asaas.~~ **Decidido: Mercado Pago (03/12/2026), detalhes na #12.**
- **Preço por documento:** sugestão para testar: R$ 9,90 a R$ 19,90.
- **Nome e domínio** do site.
- ~~**Formato da prévia (decidir antes da T09).**~~ **Decidido na T09 (03/12/2026): opção (a), ver a seção 10.** Antes, a prévia é o PDF completo com marca d'água por cima. A marca usa a mesma fonte do corpo e o rodapé diz "PRÉVIA", mas **quem tem o arquivo consegue removê-la** (e o texto pode ser copiado). Opções: (a) prévia em PDF com todos os dados digitados, mas o texto padrão cortado depois da 1ª cláusula ("[disponível após o pagamento]"): protege de verdade e é barato (recomendado); (b) prévia em HTML; (c) aceitar o risco no MVP (público pouco técnico, R$ 9,90 a R$ 19,90).
- **Visual:** direção de design (cores, tipografia, tom). Fazer um protótipo das telas antes de codar o front.
