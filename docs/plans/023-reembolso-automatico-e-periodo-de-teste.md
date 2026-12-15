# Reembolso automático e período de teste

Data: 15/12/2026. Duas entregas, cada uma num PR.

## Decisões (15/12/2026)

| Tema                                          | Decisão                                                                                                                                            |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cancelar dentro dos 7 dias                    | O cliente escolhe: cancelar e receber o dinheiro de volta (o acesso termina quando o estorno confirmar) ou só cancelar (usa até o fim do período). |
| Limite do reembolso automático                | Uma vez por conta. Os próximos pedidos vão por e-mail e são decididos no `/ops`.                                                                   |
| Começo do teste                               | No cadastro, sozinho. Contas que já existem não ganham o teste.                                                                                    |
| Repetir o teste excluindo e recriando a conta | Guardar só um código irreversível do telefone verificado e do e-mail.                                                                              |
| Assinar durante o teste                       | Os dias que sobrarem são descartados.                                                                                                              |
| Dias de teste                                 | Definidos no `/ops`; começa em 0 (desligado).                                                                                                      |

## PR A: reembolso automático

- `payments.refund_requested_at`: uma única trava contra estorno em dobro, usada pelo `/ops` e pela tela do cliente. A migration preenche os pedidos já feitos a partir do `ops_audit_log`.
- `POST /billing/cancel` aceita `{ "refund": true }`: confere o direito antes de qualquer efeito, cancela a renovação e pede o estorno total ao PSP. Se o estorno falhar, o cancelamento fica e o cliente pode tentar de novo.
- O direito pela tela: primeira cobrança paga **da conta**, dentro do prazo, sem reembolso anterior.
  Regularizar um pagamento ou reassinar cria outra assinatura; esses pedidos vão por e-mail.
- O pedido é reservado (`refund_requested_at`) numa transação curta, e o PSP é chamado fora dela.
  Recusa definitiva tira a reserva. Sem resposta, ela fica "em conferência".
- `RefundFollowUpService` (a cada 10 minutos) pergunta ao PSP sobre os pedidos abertos:
  aplica o estorno concluído cujo aviso se perdeu, confirma o que está em andamento e
  pede de novo, após 30 minutos, o que nunca chegou lá (`payments.refund_confirmed_at`).
  Só libera quando o PSP recusa ou desfaz o estorno, com erro no log.
- O status local continua mudando só pelo webhook.

## PR B: período de teste

- Número de dias em tabela própria, editado só por `ops_admin`, com auditoria. Mudar o número vale para testes novos.
- Cadastro cria o teste (`trialing`) quando o número é maior que zero e o e-mail e o telefone nunca usaram um.
- Tabela com o código irreversível (HMAC) de e-mail e telefone; a Privacidade passa a citar. Confirmar com o advogado.
- Termos deixam de dizer "Não há período de teste gratuito" quando houver teste.
