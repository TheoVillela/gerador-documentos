# Funil de vendas

Quantas pessoas chegam a cada etapa, por dia: **criou o pedido → viu a prévia → foi ao Pix → pagou → recebeu o PDF**.

## Onde mora cada etapa

| Etapa | Fonte | Observação |
|---|---|---|
| Criou o pedido | banco (`orders.created_at`) | toda linha de `orders` |
| Viu a prévia | **log** `order.previewed` | a prévia não é gravada no banco |
| Foi ao Pix (checkout) | banco (`payments`) | pedido com ao menos uma cobrança |
| Pagou | banco (`payments.status = 'paid'`) | pagamento confirmado pelo webhook |
| Recebeu o PDF | banco (`orders.status = 'delivered'`) | ver a limitação abaixo |

A limpeza LGPD apaga só os dados pessoais (`form_data`, `email`, PDF). Ela mantém a linha do pedido, com status, documento, valor e datas. Por isso o funil continua funcionando depois dos prazos.

**Limitação:** depois da limpeza, o pedido vira `expired`, seja ele um pedido entregue (30 dias) ou um não pago (48 h). Então "recebeu o PDF" só é exato para pedidos dos últimos 30 dias. Para períodos mais antigos, use "pagou" (um pedido pago sem entrega dispara o alerta `delivery.stuck`, então pago ≈ entregue).

## Consulta (banco)

Dias em horário de Brasília (UTC−3). Troque `--env staging` por nada (produção) quando houver produção.

```sql
SELECT
  date(o.created_at / 1000, 'unixepoch', '-3 hours') AS dia,
  count(*) AS criados,
  sum(EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id)) AS checkout,
  sum(EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'paid')) AS pagos,
  sum(o.status = 'delivered') AS entregues_30d,
  sum(CASE WHEN EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'paid')
           THEN o.price_cents ELSE 0 END) / 100.0 AS receita_reais
FROM orders o
GROUP BY dia
ORDER BY dia DESC
LIMIT 30;
```

Para rodar (só leitura; a saída não tem nenhum dado pessoal):

```powershell
npx wrangler d1 execute DB --env staging --remote --command "<a consulta acima numa linha>"
```

Por documento: acrescente `o.template_id` no `SELECT` e no `GROUP BY`.

## Prévias (logs)

No painel da Cloudflare: **Workers & Pages → o Worker → Logs**, com o filtro `event = order.previewed` e o período desejado. Cada linha tem `order_id` e `template_id`. Contar `order_id` distintos dá "quantos pedidos viram a prévia".

O Workers Logs guarda poucos dias no plano gratuito. Para histórico longo, anote o número semanalmente, ou grave a prévia no banco no futuro (exige migration).

## Como ler
- **criados → checkout** baixo: a prévia não convence ou o preço assusta.
- **checkout → pagos** baixo: problema no Pix (QR, prazo, confiança na página).
- **pagos → entregues** menor que pagos (nos últimos 30 dias): entrega falhando; veja os alertas `delivery.stuck`.
