# Ideia — Gerador de documentos

Respostas da etapa 1 da skill novo-projeto.

## 1. Documentos do MVP
- Recibo de pagamento
- Contrato de aluguel
- Declaração de residência
- Contrato de prestação de serviços

## 2. Público
- **Principal:** pessoa física comum, autônomos e pequenos empresários.
- **Secundário (fase 2):** corretores de imóveis. Fazem muitos contratos de aluguel e recibos, então combinam com um plano mensal, com dados salvos de imóveis e inquilinos e geração em lote.

## 3. Monetização
- **MVP:** documento avulso, pago com Pix.
- **Requisito de arquitetura:** já nascer preparado para crescer.
  - **Assinatura mensal** (ex.: plano para corretores): o pagamento fica isolado num módulo, e o modelo de dados separa "pedido" de "forma de cobrança".
  - **Novos tipos de documento sem mexer no código central:** cada documento é um template com o seu próprio schema de campos (definido como dado ou configuração). Adicionar um documento = adicionar um template.

## 4. MVP (definição de "no ar")
Fluxo completo, **sem criar conta**:
1. Escolher o documento.
2. Preencher o formulário (com validação de CPF, CNPJ, datas e valores).
3. Ver uma prévia com marca d'água.
4. Pagar com Pix.
5. Baixar o PDF final (o link de download é enviado também por e-mail).

Sem conta, o pedido é identificado por um link seguro e único, e o e-mail serve para recuperar o documento.

## 5. Restrições
- **Orçamento:** começar com custo zero ou perto de zero, aceitando um custo pequeno se simplificar.
- **Infra:** tudo num lugar só, de preferência a **Cloudflare** (Workers, Pages, D1, R2), a validar na etapa de arquitetura.
- **Prazo:** quer ver no ar logo, mas o objetivo principal é aprender. Prioridade = entender cada peça, não velocidade.
- **LGPD:** o projeto lida com CPF, endereço e dados de contrato. Coletar o mínimo, definir um prazo de retenção e apagar os dados depois.

## Resumo da ideia
1. Site que gera recibo, contrato de aluguel, declaração de residência e contrato de prestação de serviços.
2. Para pessoa física, autônomos e pequenos empresários; corretores numa fase 2.
3. Fluxo sem conta: escolher, preencher, prévia com marca d'água, Pix, PDF (com o link também por e-mail).
4. Cobrança avulsa via Pix no MVP; arquitetura preparada para assinatura e novos documentos via templates.
5. Infra simples e barata, de preferência toda na Cloudflare, com foco em aprender produção, segurança e LGPD.
