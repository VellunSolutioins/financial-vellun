# Checklist de go-live da cobrança (jurídico, fiscal, PCI)

Data: 12/12/2026. Fecha o "Prompt 0" do [plano 005](plans/005-payment-gateway-execution-plan.md#L32), os
itens que não são código e que o [rollout](004-billing-rollout.md) lista como pré-requisito de produção.

> Não é parecer jurídico. Os textos publicados foram redigidos a partir do que o sistema faz hoje e
> precisam de revisão de um advogado. A parte fiscal precisa de um contador.

## O que já foi feito

| Item                                       | Onde                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------ |
| Termos com preço, renovação, cancelamento  | [termos/page.tsx](../apps/web/src/app/termos/page.tsx)                               |
| Direito de arrependimento (7 dias)         | Termos, seção "Arrependimento e reembolso"                                           |
| Identificação do fornecedor                | Termos e Privacidade (razão social, CNPJ, endereço, telefone, a partir de `COMPANY`) |
| Encarregado (DPO) e canal de titular       | Privacidade, seção 1 e "Como exercer os seus direitos" (`contato@zeloo.app.br`)      |
| Base legal por finalidade                  | Privacidade, "Para que usamos e em que base legal"                                   |
| Prestadores nomeados, dados fora do Brasil | Privacidade, "Compartilhamento de dados" e "Dados fora do Brasil"                    |
| Prazos de retenção                         | Privacidade, "Por quanto tempo guardamos" (espelha [011](011-retencao-e-backups.md)) |
| Comprovantes de terceiros e IA             | Privacidade, "Mensagens, comprovantes e inteligência artificial"                     |
| Asaas em produção, webhook, dados de teste | Feito em 12/12/2026                                                                  |

## Dependem de você (fora do código)

| Item                           | O que fazer                                                                                                                                                 | Status       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Caixa `contato@zeloo.app.br`   | Criada (Zoho). Rotina e modelos em [019](019-atendimento-contato-e-pedidos-de-titular.md). Falta o teste de envio/recebimento real e definir um substituto. | Em andamento |
| Revisão por advogado           | Levar Termos e Privacidade. Pontos a validar: arrependimento, reajuste com 30 dias de aviso, base legal, transferência internacional.                       | Pendente     |
| NFS-e                          | Falar com o contador: enquadramento, município, emissão da nota. O recibo do Asaas não substitui a nota. O Asaas oferece emissão integrada.                 | Pendente     |
| DPA / suboperadores do Asaas   | Ler o que o Asaas diz sobre dados no contrato aceito na abertura da conta.                                                                                  | Pendente     |
| DPA dos demais prestadores     | OpenAI, Meta, Resend, Railway, Grafana: confirmar região dos dados e termos de proteção de dados de cada um.                                                | Pendente     |
| PCI DSS                        | Cenário esperado: SAQ A (checkout hospedado, sem cartão no Zeloo). Confirmar e guardar a evidência.                                                         | Pendente     |
| Plano de resposta a incidentes | Escrever (detecção, contenção, notificação da ANPD e dos titulares em até 3 dias úteis). A Privacidade já promete essa comunicação.                         | Pendente     |
| Backup do Postgres             | Preencher a tabela de [011](011-retencao-e-backups.md#backups) e fazer o primeiro ensaio de restauração.                                                    | Pendente     |

**Valores assumidos até a confirmação** (plano 022): retenção da cobrança por 5 anos, em registro anônimo.
Confirmar com contador/advogado e, se mudar, seguir a tabela "Valores provisórios" do plano.

## Compromissos que os textos assumem e o sistema ainda não cumpre sozinho

O plano para fechar todos está em [022-pendencias-operacionais-cobranca.md](plans/022-pendencias-operacionais-cobranca.md).

Cada um precisa de um responsável humano ou de código antes de crescer a base de clientes:

1. **Exclusão de conta.** Em Minha Conta, "Privacidade e dados" (com exportação dos dados), e por script para quem não
   consegue entrar ([011](011-retencao-e-backups.md#exclusão-de-conta-lgpd), [019](019-atendimento-contato-e-pedidos-de-titular.md)).
   Falta, no sandbox do Asaas, conferir que `DELETE /customers/{id}` funciona **e** se um estorno ainda é aceito depois dele.
2. **Reembolso de 7 dias.** O cliente pede na própria tela ao cancelar (só na primeira cobrança paga da conta) ou por e-mail; pelo `/ops`, em Reembolsos (só `ops_admin`): estorno total, com justificativa, auditoria e e-mail ao cliente.
   Teste ponta a ponta do estorno pelo `/ops` feito em 15/12/2026 (assinatura, cancelamento, estorno no cartão).
   Falta conferir que o webhook de produção do Asaas inclui `PAYMENT_REFUNDED` e `PAYMENT_REFUND_IN_PROGRESS`, e repetir o teste pela tela do cliente depois do deploy.
   Aplicar a migration `payment_refund_requested_at` em produção.
3. **Aviso de 30 dias antes de mudar o preço.** Só vale se algum dia se reajustar quem já assina, e hoje o sistema não faz isso:
   mudar o preço de um plano vale só para contratações novas (a assinatura mantém o valor contratado). Os Termos dizem exatamente isso,
   e a tela de planos do `/ops` avisa. A ferramenta de reajuste (aviso aos assinantes, vigência, atualização no Asaas) só se constrói
   quando houver decisão de reajustar ([plano 022](plans/022-pendencias-operacionais-cobranca.md), fase 4).
4. **Preços nos Termos.** Vêm do banco (`GET /billing/public-plans`), com atualização de até 1 hora; se a API estiver fora, o texto
   manda olhar a tela de contratação. Não há mais número para lembrar de trocar.
5. **Cancelamento.** Feito em Minha Conta, Assinatura; vale ao fim do período pago (`BillingService.cancel`).
6. **Carência de 3 dias** em cobrança recusada (`GRACE_DAYS`). O texto lê `BILLING_POLICY` e a API é amarrada por tipo a ela:
   mudar um lado sem o outro não compila.

## Ordem sugerida

1. Antes de divulgar para clientes pagantes: caixa de e-mail, revisão do advogado, conversa com o contador sobre NFS-e.
2. Logo depois: DPAs, SAQ A, plano de incidentes.
3. Em seguida: exclusão de conta (plano 008) e aviso de reajuste.
