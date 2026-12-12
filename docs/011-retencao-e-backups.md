# Retenção de dados e backups

Escrito para quem opera o Financial Vellun. Responde três perguntas: o que o
sistema guarda, por quanto tempo, e como recuperar se algo for perdido.

Origem: etapa S4 do [plano de segurança](plans/012-plano-implementacao-seguranca.md).

## O que é guardado e por quanto tempo

| Dado                               | Onde                                                        | Retenção                              | Como é aplicada                                                                                           |
| ---------------------------------- | ----------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Texto das mensagens do WhatsApp    | `ai_messages.content`                                       | 90 dias (`AI_CONTENT_RETENTION_DAYS`) | Job diário às 4h substitui o texto por `[conteúdo removido por retenção]`; a linha permanece              |
| Texto que originou uma extração    | `ai_extracted_transactions.raw_input`                       | 90 dias (a mesma variável)            | Mesmo job                                                                                                 |
| Leitura de comprovante (terceiros) | `ai_extracted_transactions.extracted_payload.receipt`       | 90 dias (a mesma variável)            | Mesmo job remove a chave `receipt` do JSON (nomes e documentos mascarados); o resto do payload fica       |
| Falhas do pipeline                 | `ops_failed_messages`                                       | `retention_until` da própria linha    | Job diário às 3h apaga a linha                                                                            |
| Links de redefinição de senha      | `password_reset_tokens` (só o hash)                         | Até 1 hora                            | Apagado ao redefinir, ao pedir outro link ou ao trocar senha/e-mail; job diário às 4h apaga os vencidos   |
| Links "Não fui eu" (e-mail antigo) | `email_change_revert_tokens` (hash do link + e-mail antigo) | Até 7 dias                            | Apagado ao ser usado (com os outros da conta); job diário às 4h apaga os vencidos                         |
| Sessões de login (IP, navegador)   | `user_sessions`                                             | 30 dias depois de encerrada           | Job diário às 4h apaga as revogadas ou vencidas há mais de 30 dias; sessão ativa nunca sai                |
| Eventos de login (IP, navegador)   | `user_security_events` (`login`, `login_failed`)            | 30 dias                               | Job diário às 4h apaga os mais antigos                                                                    |
| Trilha de mudanças de identidade   | `user_security_events` (demais tipos)                       | Sem expurgo                           | Append-only: só sai junto com a conta                                                                     |
| Trilha de operações                | `ops_audit_log`                                             | Sem expurgo                           | Append-only                                                                                               |
| Lançamentos, contas, categorias    | tabelas do produto                                          | Enquanto a conta existir              | Exclusão de conta (LGPD)                                                                                  |
| Cobrança de conta excluída         | `subscriptions`, `payments`, `payment_webhook_events`       | 5 anos (provisório, ver abaixo)       | Sem dono (`user_id` nulo) e sem dado pessoal; `BillingRetentionService` apaga às 4h o que passou do prazo |

**Por que o texto some e a linha fica:** o lançamento criado já vive em
`transactions`, e o contexto que o agente usa é de dias. Manter a linha preserva
a idempotência por `providerMessageId`, o encadeamento das conversas e as
métricas de volume.

`AI_CONTENT_RETENTION_DAYS=0` desliga o expurgo. O job roda em lotes de 500
linhas, de madrugada, para não competir com o tráfego do dia.

## O que sai do sistema

- **Provedor de IA (OpenAI):** recebe o texto da mensagem e o contexto montado em
  `message_processor._build_context` (categorias, contas, data e as últimas
  mensagens). Não recebe e-mail, CPF/CNPJ, endereço nem identificadores da conta.
- **Meta (WhatsApp):** recebe o número e o texto da resposta enviada.
- **Grafana Cloud (logs):** recebe log estruturado. Telefone sai com hash em
  produção (`safe_phone`); conteúdo de mensagem não é registrado.

## Backups

O Postgres é gerenciado pelo Railway, que faz os backups da instância. O que
precisa estar decidido e verificado (preencher; enquanto houver "a definir", o
backup não está sob controle de ninguém):

| Item                             | Valor                                                    |
| -------------------------------- | -------------------------------------------------------- |
| Backup habilitado no Railway     | a definir (conferir no painel)                           |
| Frequência                       | a definir                                                |
| Retenção (quantos dias/cópias)   | a definir                                                |
| Onde ficam as credenciais        | a definir (cofre da equipe, nunca o repositório)         |
| Quem pode restaurar              | a definir                                                |
| Tempo máximo aceitável sem dados | a definir (quanto de lançamento a empresa aceita perder) |

### Restauração — procedimento

```bash
# 1. Criar uma instância NOVA a partir do backup. Nunca restaurar por cima da
#    instância em uso: a restauração é destrutiva.
# 2. Conferir a instância restaurada, sem tráfego real. O script é somente
#    leitura e mostra o host e o banco antes de tudo: confira que NÃO é produção.
DATABASE_URL="<url da instância restaurada>" \
  pnpm --filter @financial-vellun/api db:verify:restore
#    Ele sai com código 1 se as migrations divergirem do repositório, e imprime
#    a contagem de users, accounts, transactions, credit_card_invoices e
#    ai_messages, além do lançamento e da mensagem mais recentes.
# 3. Conferências manuais:
#    - as contagens estão próximas das de produção no horário do backup;
#    - o lançamento mais recente bate com o horário do backup;
#    - login de um usuário de teste funciona (API local apontada para a cópia).
# 4. Só então redirecionar a aplicação, se a restauração for para valer.
```

### Registro de ensaios

Sem ensaio, o backup é uma suposição. Repetir a cada trimestre e depois de
qualquer mudança de plano ou de instância no Railway.

| Data | Backup usado (horário) | Tempo até consultável | `db:verify:restore` | Login de teste | Quem |
| ---- | ---------------------- | --------------------- | ------------------- | -------------- | ---- |
| —    | —                      | —                     | —                   | —              | —    |

**Pendente:** o primeiro ensaio.

## Exclusão de conta (LGPD)

Implementada em `apps/api/src/privacy/` (`AccountDeletionService`), conforme o
[plano 022](plans/022-pendencias-operacionais-cobranca.md), que substitui a
[008](plans/008-account-deletion-lgpd-plan.md).

**Como é acionada** (a mesma implementação nos dois caminhos):

- **Minha Conta, "Privacidade e dados"** (`POST /privacy/account/delete`): pede a senha
  atual, limita a 5 tentativas por 15 minutos (senha errada é 403, para não gastar duas
  tentativas) e não depende de assinatura ativa. `GET /privacy/account/preview` alimenta o
  modal e `GET /privacy/export` baixa os dados do titular em JSON, sem hashes, tokens nem
  payload técnico do PSP (a cobertura é testada contra o schema).
- **Último recurso:** `privacy:delete-account`, que o responsável roda depois de conferir
  que o pedido veio do e-mail cadastrado. Roteiro em
  [019](019-atendimento-contato-e-pedidos-de-titular.md#exclusão-de-conta).

Ordem de `execute`:

1. **Asaas primeiro, fora da transação:** cancela as assinaturas vivas. Se falhar,
   aborta e nada local foi tocado.
2. **Transação única:** cancela as assinaturas localmente (com um registro em
   `subscription_audits`, ação `account_deleted`), tira o dado pessoal dos payloads de
   webhook e das auditorias, apaga conversas de IA, contatos de WhatsApp e mensagens
   com falha (pelo hash do telefone) e, por fim, o `User`. A cascata leva o resto.
3. **Melhor esforço:** apaga o cliente no Asaas e envia o e-mail de confirmação ao
   endereço capturado antes da exclusão. Falha aqui não desfaz a exclusão.

   **Exceção:** se há pagamento dentro dos 7 dias de arrependimento, o cliente do Asaas
   **não** é apagado na hora, porque o estorno é feito nele. O `BillingRetentionService`
   faz uma passada diária (4h30, `releaseProviderCustomers`) que apaga o cliente das
   assinaturas sem dono quando já não há pagamento recente, e tenta de novo, no dia
   seguinte, o que o Asaas recusou. Conferir no sandbox se o Asaas aceita apagar cliente
   com cobranças.

Prova de que a exclusão aconteceu: o log estruturado `account_deleted` (segue a retenção
do provedor de logs). Quando havia assinatura viva, há também o registro `account_deleted`
em `subscription_audits`, que sobrevive à conta.

- `user_security_events` sai junto com a conta (cascata a partir de `users`); o
  trigger recusa alteração e `TRUNCATE`, mas não a exclusão em cascata (provado em
  teste de integração).
- **Cobrança retida:** `subscriptions.user_id` e `payments.user_id` viram nulos
  (`SetNull`). O registro fica sem nome, e-mail, documento, telefone e sem o id do
  usuário; ficam os ids do Asaas (`cus_…`, `sub_…`, `pay_…`), que casam o registro com a
  nota fiscal e o extrato e sozinhos não identificam ninguém. Um aviso tardio do PSP
  sobre uma assinatura sem dono só registra a cobrança: não reativa nem cancela nada.
- **Prazo provisório:** `billingRetentionYears = 5`, assumido em 12/12/2026 sem
  confirmação de contador ou advogado. Para mudar, ajustar `BILLING_POLICY` e
  `privacy.constants.ts` (o compilador acusa se os dois divergirem).
- **Retenção:** `BillingRetentionService` só toca registro **sem dono**. O prazo conta do
  último evento de cobrança, não da exclusão da conta. A cobrança de quem tem conta
  nunca é apagada por ele.
- **Completude:** `account-data-classification.spec.ts` lê o schema e falha se surgir
  tabela ligada ao usuário sem tratamento declarado em `account-data-classification.ts`.

**O que continua fora da exclusão (de propósito):**

- `ops_audit_log` (append-only) guarda o id do alvo e as justificativas dos operadores.
- `subscription_exemptions` é telefone de sócio/equipe, não de cliente.
- Eventos de webhook que nunca foram ligados a uma assinatura e não citam o usuário não
  são achados; os que o citam são religados e saem pela retenção.
- **Redis do agente**: a exclusão não o limpa, porque o estado por telefone expira sozinho em
  pouco tempo (decisão da fase 3.4 do plano 022, depois de conferir os prazos no código).
  Prazos **padrão**; se uma variável de ambiente os mudar, vale o novo valor:
  - `conv:{telefone}` (estado da conversa): 30 minutos (`CONVERSATION_STATE_TTL_SECONDS`);
  - `quota:ai:{telefone}:{dia}` (contador de mensagens): 2 dias, só um número;
  - `job:reply:{jobId}` (resposta já calculada): 24 horas (`JOB_DEDUPE_TTL_SECONDS`), sem telefone na chave;
  - `proc:lock:{telefone}` (trava de processamento): 120 segundos;
  - `dlq:notified:{telefone}` (aviso de falha já enviado): 10 minutos (`DLQ_USER_NOTICE_COOLDOWN_SECONDS`);
  - `group:lock:{telefone}` (trava do agrupamento): 30 segundos;
  - `group:{telefone}`, `group:first:{telefone}` e o telefone em `group:due` (mensagens aguardando
    agrupamento): **sem TTL**. O grupo vence em 30 segundos (`MESSAGE_BUFFER_MAX_AGE_SECONDS`) e o
    flusher o esvazia ao publicar. Se a publicação falhar (broker fora) ou o worker estiver parado,
    o grupo fica no Redis, com o texto das mensagens, até o próximo flush bem-sucedido;
  - `buffer:{telefone}`: backend antigo, desligado por padrão (`MESSAGE_BUFFER_BACKEND=memory`).
- Redis, depois da exclusão: mensagem de texto do mesmo número ainda entra no agrupamento (a
  checagem de vínculo só vem depois, no processamento, que responde "não vinculado"), e o
  grupo some no flush seguinte. O teste `apps/ai-agent/tests/test_redis_state_retention.py` falha
  se um desses prazos padrão passar do limite acima (um dia; dois, para cota e resposta), para
  obrigar uma nova decisão: documentar ou criar a purga por telefone.
- Nome em texto livre do PSP: sai quando tem 8 caracteres ou mais e bate com o nome
  cadastrado; um nome curto ou escrito de outro jeito pode ficar numa descrição ou mensagem
  de erro retida. Os campos de nome, e-mail, documento, telefone e endereço saem sempre.
- Checkout ainda não pago na hora da exclusão: o PSP não tem como ser avisado antes de
  conhecer a assinatura. Se ele for pago depois, a primeira cobrança paga manda cancelar a
  assinatura no Asaas (`ChargeSyncService.orphanCancellation`), e a cobrança fica registrada
  sem dono. A cobrança dessa primeira vez ainda acontece.
- Backups: a exclusão não alcança cópias já feitas; elas expiram pelo prazo da tabela de
  backups acima.
- Mídia de comprovantes: o sistema não grava a imagem fora do Postgres (ela só passa pelo
  modelo de visão), então não há arquivo a apagar.
