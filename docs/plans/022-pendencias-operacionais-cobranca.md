# Plano: pendências operacionais da cobrança (Termos e Privacidade)

## Contexto

Em 12/12/2026 os [Termos](../../apps/web/src/app/termos/page.tsx) e a [Política de Privacidade](../../apps/web/src/app/privacidade/page.tsx) passaram a prometer coisas que o sistema ainda não cumpre sozinho. O checklist em [018](../018-checklist-go-live-billing.md) lista as pendências fora do código. Este plano cobre as que são código ou processo do produto:

| #   | Promessa no texto                                          | Situação hoje                                                                                                |
| --- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1   | Atendimento em `contato@zeloo.app.br`, resposta em 15 dias | Caixa criada. Nenhum e-mail do sistema cita o endereço, e não há controle do prazo.                          |
| 2   | Exclusão de conta a pedido                                 | Não existe tela, endpoint nem procedimento. A [008](008-account-deletion-lgpd-plan.md) não saiu do papel.    |
| 3   | Reembolso integral em 7 dias                               | `refundPayment` existe no adapter do Asaas, mas **nada o chama**. O painel não lista pagamentos por usuário. |
| 4   | Aviso de 30 dias antes de mudar o preço                    | Não há envio. O preço novo só vale para checkouts novos, e assinante atual mantém o valor.                   |
| 5   | Preços e carência escritos no texto                        | R$ 49,90, R$ 499,00 e 3 dias estão copiados à mão nos Termos.                                                |

Este plano **substitui a [008](008-account-deletion-lgpd-plan.md)** no que ela previa para sessão e telefone, e a atualiza no resto (ver fase 3).

## O que o código já tem e muda o desenho

- **Estorno pelo webhook.** `PAYMENT_REFUNDED` já cancela a assinatura, inclusive no Asaas (`refundCancellation` em [charge-sync.service.ts:430](../../apps/api/src/billing/services/charge-sync.service.ts#L430)). Basta disparar o estorno: o resto do ciclo acontece sozinho.
- **Sessão em banco.** O JWT é validado contra `user_sessions` ([jwt.strategy.ts:27](../../apps/api/src/auth/strategies/jwt.strategy.ts#L27)), e a sessão cai em cascata com o usuário. Excluir o usuário derruba o acesso na hora. **Não precisa** do `UserStatus`, do `deletion_requested` nem do store de refresh token que a 008 pedia.
- **Cascata.** 23 relações com `User` são `Cascade`. Duas são `SetNull`: `whatsapp_contacts` e `ai_conversations`. Por isso `AiMessage` e o telefone **sobrevivem** à exclusão do usuário, e `phoneNumber` é `@unique`, o que travaria um novo cadastro com o mesmo número.
- **Assinaturas e pagamentos também são `Cascade`.** Excluir o usuário hoje apagaria o registro de cobrança que a Privacidade promete reter por obrigação legal.
- **Painel de operações.** Papéis `viewer`, `operator` e `ops_admin`, permissão separada `canViewSensitive` e auditoria append-only com `OpsAuditService.record`. Toda ação nova segue esse molde.
- **Estado do agente em Redis por telefone:** `conv:`, `group:`, `buffer:`, `quota:ai:`. Decidido na fase 3.4: expira sozinho, não precisa de purga.

## Decisões (padrão recomendado; me diga se discorda)

| #   | Decisão                                | Padrão recomendado                                                                                                                                |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Como reter cobrança depois da exclusão | `subscriptions.user_id` e `payments.user_id` passam a nulos (`SetNull`), com o PII anonimizado. Mantém as chaves estrangeiras e o histórico.      |
| D2  | Quem pode reembolsar                   | Só `ops_admin`. Mexe em dinheiro.                                                                                                                 |
| D3  | Reembolso fora dos 7 dias              | Permitido com motivo obrigatório. A tela avisa que está fora do prazo do texto.                                                                   |
| D4  | Prazo de retenção de cobrança/fiscal   | **Provisório: 5 anos**, em registro **anônimo** (sem nome, CPF, e-mail ou telefone). Confirmar com contador/advogado (ver "Valores provisórios"). |
| D5  | Política de reajuste                   | Assinante atual **mantém o preço contratado**. Reajuste forçado só com ferramenta própria (fase 4, adiada).                                       |
| D6  | Exclusão síncrona ou em job            | Síncrona, em uma transação. O volume por usuário é pequeno e o job traria o estado `deletion_requested`.                                          |
| D7  | Exclusão de conta                      | Autoatendimento em Minha Conta, direto. Pedido por e-mail (raro) se resolve orientando o uso do app ou, em último caso, por script.               |

## Valores provisórios (a confirmar com contador/advogado)

Para não parar o trabalho, assumimos em 12/12/2026:

1. **Prazo:** 5 anos de retenção da cobrança depois do último evento.
2. **Forma:** registro anônimo basta. Não guardamos quem pagou; a prova de identidade fica na NFS-e, com o emissor.

Perguntas a levar:

- Por quantos anos devo guardar os registros de cobrança depois que o cliente cancela ou exclui a conta?
- Com a NFS-e emitida e guardada no emissor, posso guardar no meu banco só um registro sem identificação, ou preciso manter nome e CPF do pagador?
- Há prazo diferente para o que serve de defesa em contestação de cobrança (chargeback)?

**O que muda quando a resposta chegar:**

| Resposta                     | Alteração                                                                                                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Outro prazo                  | Um número em `BILLING_POLICY.billingRetentionYears`. O texto da Privacidade acompanha pelo teste da fase 1.                                                                                                               |
| "Precisa guardar quem pagou" | Revisar D1: em vez de anonimizar tudo, guardar um registro mínimo identificável (nome, documento, valor, data) numa tabela própria, com base legal e prazo na Privacidade. Muda a migration e o `AccountDeletionService`. |
| Prazo maior para chargeback  | Prazo maior só para os pagamentos que tiveram contestação.                                                                                                                                                                |

## Fase 0: e-mail de contato (P) ✅ feita (menos o teste de envio real)

**Objetivo:** o endereço existe de ponta a ponta e o prazo de 15 dias tem dono.

> **Como ficou (PR 2):** itens 1 a 3 e 5 feitos. Desvios do plano: `MAIL_REPLY_TO` **vazio assume `contato@zeloo.app.br`** em vez de omitir o `Reply-To` (assim o Railway não precisa de variável nova para o comportamento certo); um valor que não parece e-mail impede a API de subir, só com `MAIL_PROVIDER=resend`. O procedimento está em [019](../019-atendimento-contato-e-pedidos-de-titular.md).
> **Item 4 (entrega):** o DNS foi conferido (Zoho recebe no raiz, Resend envia por `send.`; DMARC `p=none` sem `rua`, melhoria sugerida no 019). O **teste real de envio e recebimento** (Gmail → caixa, reset → Gmail, Responder) é do Bruno, depois do deploy: roteiro no fim do 019.

1. **Fonte única.** ✅ `CONTACT_EMAIL` já está em `packages/shared/src/policy.ts` (fase 1) e saiu de [company-info.tsx](../../apps/web/src/components/marketing/company-info.tsx). A API não importa valores do `shared`: nos templates de e-mail ela lê o endereço de uma constante própria, amarrada por tipo como o `GRACE_DAYS`.
2. **E-mails do sistema.** Os três templates ([password-reset](../../apps/api/src/mail/password-reset.template.ts), [password-changed](../../apps/api/src/mail/password-changed.template.ts), [email-changed](../../apps/api/src/mail/email-changed.template.ts)) ganham um rodapé "Dúvidas? Escreva para contato@zeloo.app.br". O remetente continua `nao-responda@`.
3. **`Reply-To`.** Nova variável `MAIL_REPLY_TO` (opcional) em [resend-mail.transport.ts](../../apps/api/src/mail/resend-mail.transport.ts), em `apps/api/.env.example` e no Railway. Quem responde a um aviso de segurança cai na caixa certa, não numa caixa que ninguém lê.
4. **Entrega.** Conferir SPF, DKIM e DMARC de `zeloo.app.br` para receber na caixa nova **e** continuar enviando pelo Resend. Mandar um e-mail de fora para a caixa e um de reset de senha para um Gmail, e checar que nenhum cai em spam.
5. **Processo (sem código).** Definir quem lê a caixa, a rotina (diária) e três respostas-modelo: reembolso, exclusão e exercício de direitos. Registrar em `docs/` o procedimento. Até a fase 3, o controle do prazo de 15 dias é uma planilha com data do pedido e data-limite.

**Aceite:** e-mail de reset chega com rodapé e `Reply-To`; resposta a ele chega na caixa; existe quem responda.

## Fase 1: uma só fonte para política, preço e prazos (P) ✅ feita

**Objetivo:** mudar um número muda o código e o texto juntos, ou o projeto deixa de compilar.

1. **Constantes em `packages/shared/src/policy.ts`** (`BILLING_POLICY`, `CONTACT_EMAIL`, `formatDays`). Termos e Privacidade interpolam daqui em vez de digitar `3`, `7`, `30`, `15`.
   - **A API não importa valor do `shared`**, só tipo (um valor em runtime não chega ao `dist/`; é a regra já documentada em `features.ts`). Então a API mantém a cópia dela, **amarrada por tipo**: `GRACE_DAYS: (typeof BILLING_POLICY)['graceDays'] = 3` em [billing.constants.ts](../../apps/api/src/billing/billing.constants.ts). Mudar só um dos lados quebra o `tsc` (conferido: `Type '4' is not assignable to type '3'`).
   - Cada novo prazo que o código passe a cumprir (`refundWindowDays` na fase 2, `billingRetentionYears` na 3.5) entra em `BILLING_POLICY` e ganha a mesma amarra no lado da API **no PR que o usa**. Entram agora só os quatro que os textos já citam.
2. **Preço vindo do banco.** `GET /billing/public-plans` ([billing-public.controller.ts](../../apps/api/src/billing/billing-public.controller.ts)): sem login, só planos ativos (a mesma lista da tela de assinatura), só `name`, `price` (duas casas), `currency`, `interval`, com `Cache-Control: public, max-age=300`. Fica num controller à parte porque o `BillingController` exige login na classe inteira. O rate limit global por IP vale como nas demais rotas.
3. **Termos buscam no servidor** ([public-plans.ts](../../apps/web/src/lib/public-plans.ts)), com `revalidate` de 1 hora e `export const revalidate` na própria página, para a versão sem preços não ficar congelada se a API estiver fora no build.
4. **Falha segura.** API fora, lenta (timeout de 5 s), 5xx, lista vazia ou resposta fora do formato: a seção diz "o valor de cada plano aparece na tela de contratação" em vez de citar número velho.
5. **Testes.**
   - API: `listPublicPlans` não vaza id, código, descrição nem recursos; preço sempre com duas casas; usa a lista de planos ativos. O controller não tem guard (travado por teste, com o `BillingController` como contraste) e responde com `Cache-Control`.
   - Web: **não há executor de testes no `apps/web`**, e instalar um só para isto seria escopo à parte. A garantia aqui é por construção (os textos não têm esses números digitados) mais a amarra de tipo. A lógica de busca foi verificada com um script contra uma API de mentira, cobrindo resposta válida, 500, formato quebrado, lista vazia, porta fechada e API que não responde.
6. A data "Última atualização" dos textos continua manual. Qualquer mudança em `policy.ts` pede atualizá-la no mesmo PR.

**Aceite:** trocar `graceDays` para 5 em `policy.ts` faz a API deixar de compilar até `GRACE_DAYS` acompanhar, e o texto dos Termos muda sozinho; plano oculto não aparece nos Termos. ✅

**Fora desta fase (continuam digitados nos textos):** os 90 dias de retenção das mensagens e os 30 dias dos registros de login, citados na Privacidade. Vêm de `AI_CONTENT_RETENTION_DAYS` e do job de sessões, em outro serviço; entram em `policy.ts` quando alguém mexer nesses prazos.

## Fase 2: reembolso pelo painel (M) ✅ feita (falta o teste no sandbox)

> **Como ficou (PR 4), com os desvios do plano:**
>
> - **Onde:** controller e serviços próprios em `apps/api/src/ops/billing/` (`GET` e `POST …/:id/refund` em `ops/billing/payments`) e página própria `/ops/reembolsos`, só para `ops_admin` no menu. Não entrou em `/ops/pagamentos`, que lista eventos de webhook e não pagamentos.
> - **Guarda contra pedido duplicado:** em vez de "checar a auditoria e depois chamar", o serviço segura o lock da linha do pagamento (`SELECT … FOR UPDATE`) numa transação que checa a auditoria, chama o Asaas e grava a auditoria. A versão sem lock tinha corrida: dois cliques liam "não existe pedido" e os dois chamavam o Asaas. Teste de integração em Postgres real (dois `refund()` em paralelo, `refundPayment` chamado uma vez); sem a linha do lock, o teste falha.
> - **Erro "já solicitado" do Asaas:** não é reconhecido por texto. Um erro do Asaas vira falha auditada (`failure`) com mensagem útil ao operador, e a guarda é o lock mais a auditoria.
> - **Só estorno total.** Não há `amount` na API nem na tela (o comportamento do `PAYMENT_PARTIALLY_REFUNDED` não foi verificado).
> - **Cancela a assinatura só se for o pagamento mais recente.** É a regra do webhook (`hasNewerDecisiveCharge`), e o modal e o e-mail dizem qual é o caso. Estornar cobrança antiga ou duplicada não cancela.
> - **Prazo:** `REFUND_WINDOW_DAYS` na API, amarrado por tipo a `BILLING_POLICY.refundWindowDays`; dias de calendário em Brasília, último dia incluso; sem `paidAt` não é "fora", é "sem data".
> - **E-mail** `refund-requested`, depois do commit e sem relançar: se não sair, o estorno continua válido e a tela avisa.
> - **Checkout só aceita cartão** (`billingTypes: ['CREDIT_CARD']`), então não há PIX nem boleto a tratar.
> - **Falta (é do Bruno):** teste ponta a ponta no sandbox (assinar, estornar, ver o webhook, assinatura `canceled`) e conferir que o webhook de **produção** do Asaas assina `PAYMENT_REFUNDED` e `PAYMENT_REFUND_IN_PROGRESS`.

**Objetivo:** um operador cumpre o pedido de arrependimento sem SQL e sem abrir o Asaas.

### 2.1 Achar o pagamento

A listagem de `/ops/pagamentos` é de **eventos de webhook**, não de pagamentos. Criar `GET /ops/billing/payments?email=…` (e por `paymentId`):

- devolve pagamentos do usuário com `status`, valor, `paidAt`, **dias desde o pagamento**, `withinRefundWindow` e plano;
- a busca por e-mail exige `canViewSensitive` e grava auditoria de visualização, como as telas de falha já fazem.

### 2.2 Estornar

`OpsPaymentsActionsService.refund(paymentId, { reason, amount? }, operator)`:

- só `ops_admin` (D2); só pagamento `paid` do Asaas; recusa se já está `refunded`;
- **guarda contra pedido duplicado.** Enquanto o estorno está `REFUND_REQUESTED` ou `REFUND_IN_PROGRESS`, o adapter mantém o pagamento como `paid` de propósito ([asaas.mapper.ts:58](../../apps/api/src/billing/providers/asaas/asaas.mapper.ts#L58)): o estorno ainda pode ser negado, e `refunded` cancela a assinatura sem volta. Logo o status local não basta. Recusar também quando já existe auditoria `paymentRefunded` com sucesso para o mesmo pagamento, e tratar o erro do Asaas de "já solicitado" como `skipped`, não como falha;
- chama `provider.refundPayment`, **sem** alterar o status local. Quem muda é o webhook `PAYMENT_REFUNDED`, que também cancela a assinatura (mesmo caminho do estorno feito direto no Asaas). Até o estorno concluir, o usuário **continua com acesso**; a tela do operador e o e-mail dizem isso;
- auditoria com `OPS_AUDIT_ACTIONS.paymentRefunded`: antes, depois, motivo, `withinRefundWindow`, valor;
- fora dos 7 dias é permitido, com motivo (D3). O painel mostra o aviso;
- erro do PSP vira `PaymentProviderError` e a ação sai auditada como `failure`.

### 2.3 Tela e aviso

- Botão "Reembolsar" na tela de pagamentos do `/ops`, com modal: motivo obrigatório, valor, selo "dentro/fora dos 7 dias", confirmação. Mobile first.
- Novo template `refund-confirmation` em `apps/api/src/mail/`: "Seu reembolso foi solicitado. O valor aparece na fatura em alguns dias, conforme a operadora do cartão", com o contato.

### 2.4 Verificar antes de liberar

- No Asaas, confirmar que o webhook inclui `PAYMENT_REFUNDED` (e `PAYMENT_REFUND_IN_PROGRESS`, tratado em [asaas.mapper.ts:59](../../apps/api/src/billing/providers/asaas/asaas.mapper.ts#L59)).
- Teste ponta a ponta no **sandbox**: assinar, estornar pelo painel, ver o webhook chegar, a assinatura virar `canceled` e o acesso cair.
- Estorno parcial: confirmar o comportamento do Asaas antes de expor `amount` na tela. Se houver dúvida, a primeira versão só faz estorno total.

**Testes:** serviço (papel, status inválido, duplo clique, janela, falha do PSP, auditoria); integração com provedor falso.
**Aceite:** estorno de uma assinatura de teste termina com pagamento `refunded`, assinatura `canceled`, e-mail enviado e uma linha de auditoria.

## Fase 3: exclusão de conta e exportação (G)

**Objetivo:** cumprir "a pedido, apagamos ou anonimizamos, exceto o que a lei manda reter".

### 3.1 O serviço (uma só implementação)

`AccountDeletionService` em `apps/api/src/privacy/`, com duas operações:

- `preview(userId)`: **só leitura**. Devolve a contagem do que será apagado, do que será anonimizado e o que existe no Asaas. A tela mostra o resumo no modal de confirmação, e o script (3.3) o imprime antes de pedir `--confirm`.
- `execute(userId, { requestedBy })`, nesta ordem:
  1. **Asaas primeiro, fora da transação:** cancelar a assinatura (idempotente). Se falhar, aborta com mensagem clara e nada local foi tocado.
  2. **Transação única:**
     a. apagar as mensagens e conversas de IA e o contato de WhatsApp do usuário (as relações são `SetNull`, então não caem sozinhas) e liberar o `phoneNumber` para novo cadastro;
     b. anonimizar cobrança retida (D1): `subscriptions` e `payments` com `user_id` nulo, e `sanitizedPayload` e `metadata` sem PII;
     c. apagar o `User`. A cascata leva contas, lançamentos, cartões, faturas, categorias, contatos, notas, lembretes, metas, comprovantes, sessões e eventos de segurança.
  3. **Depois, melhor esforço:** apagar o cliente no Asaas (se o PSP recusar por haver cobrança retida, registrar e seguir) e limpar o Redis do agente (ver 3.4).
  4. Enviar e-mail de confirmação **para o endereço capturado antes** da exclusão.
- Migration (D1): `subscriptions.user_id` e `payments.user_id` viram `String?` com `onDelete: SetNull`. Revisar todo código que assume `userId` não nulo nessas duas tabelas.
- **Teste de integração obrigatório:** o trigger append-only de `user_security_events` recusa `UPDATE` e `TRUNCATE`; a [011](../011-retencao-e-backups.md) afirma que a cascata passa. Provar com o banco real.
- **Teste de completude:** um teste varre o schema e falha se existir tabela com `user_id` que não seja apagada nem anonimizada de propósito. Evita o furo silencioso quando uma tabela nova aparecer (a 008 já nasceu desatualizada: cartões, faturas, notas e comprovantes não existiam).

### 3.2 Autoatendimento em Minha Conta (o caminho principal)

- "Privacidade e dados" em [conta/page.tsx](../../apps/web/src/app/app/conta/page.tsx): "Exportar meus dados" e "Excluir minha conta".
- Exclusão: modal destrutivo, senha atual, texto dizendo o que some e o que a lei manda reter, aviso de que a assinatura é cancelada. Depois: limpar sessão e ir para o login com a mensagem.
- Endpoints `DELETE /privacy/account` e `GET /privacy/export` **sem** `ActiveSubscriptionGuard` (quem está bloqueado por falta de pagamento também precisa poder sair), com `Throttle`.
- Exportação em JSON (dados da conta, perfil, contas, lançamentos, contatos, assinatura e pagamentos), só do próprio `userId`, com teste de isolamento entre usuários.
- Atualizar os Termos ("Encerramento da conta") e a Privacidade para dizer que dá para excluir e exportar no aplicativo, mantendo o e-mail como alternativa.

### 3.3 Pedido por e-mail (raro, sem tela nova)

O texto promete atender por e-mail, e alguém pode escrever sem conseguir entrar. Sem montar painel para isso:

- **Quem esqueceu a senha:** o fluxo "esqueci minha senha" já existe. A resposta-modelo orienta redefinir a senha e excluir pela tela. Isso cabe no prazo de 15 dias e dispensa verificar identidade à mão.
- **Último recurso:** script `pnpm --filter @financial-vellun/api privacy:delete-account -- --email x`, que só chama `preview` por padrão e exige `--confirm` para executar. Roda você, depois de conferir que o pedido veio do **e-mail cadastrado**, no mesmo banco de produção que você já usa pelo console do Railway.
- **Prazo de 15 dias:** continua na planilha da fase 0.
- **Adiado de propósito:** o model `PrivacyRequest` e a tela `/ops/privacidade` (pedidos com vencimento e selo de atraso). Só vale construir se o volume de pedidos por e-mail passar de poucos por mês ou se um prazo for perdido.

### 3.4 Estado do agente em Redis (decidir)

`conv:{phone}`, `group:{phone}`, `buffer:{phone}` e `quota:ai:{phone}:{dia}` ficam presos ao telefone. Primeiro, **conferir os TTLs**. Se todos expiram em horas ou dias, basta documentar. Se algum vive muito mais, criar `POST /internal/phones/purge` no agente (chave interna, mesmo padrão dos demais endpoints internos) e chamá-lo no passo 3.1.3.

**Como ficou (PR 7):** os TTLs foram conferidos no código e **não há purga**. `conv:` vive 30 minutos, `quota:ai:` 2 dias (só um contador), `job:reply:` 24 horas, `group:` sem TTL, mas esvaziado pelo flusher quando o grupo vence (30 s; se a publicação falhar, fica até o próximo flush bem-sucedido), e `buffer:` é um backend desligado por padrão. Mensagem de texto do mesmo número, depois da exclusão, ainda entra no agrupamento (a checagem de vínculo vem depois). Em vez do endpoint `POST /internal/phones/purge`, ficou um teste (`test_redis_state_retention.py`) que trava os prazos padrão e força a decisão de novo se algum subir. Detalhe em [011](../011-retencao-e-backups.md#exclusão-de-conta-lgpd).

### 3.5 Fim da retenção da cobrança anonimizada (D4)

Reter por 5 anos só é verdade se algo apaga depois. Novo `BillingRetentionService`, no molde dos serviços de retenção que já existem (`session-retention`, `ai-retention`): cron diário, em lotes.

- **O que apaga:** `payments` com `user_id` nulo cujo último evento (`paid_at`, senão `created_at`) passou de `billingRetentionYears`; depois, as `subscriptions` com `user_id` nulo que ficaram sem pagamento e cuja atividade mais recente também passou do prazo; por fim, os `payment_webhook_events` e `subscription_audits` dessas assinaturas.
- **O que nunca toca:** registros com `user_id` preenchido. A cobrança de quem tem conta ativa não é expurgada por este job.
- **Contagem do prazo:** a partir do último evento de cobrança, não da data da exclusão da conta.
- **Teste:** com o relógio simulado, registro anônimo de 5 anos e 1 dia sai, de 4 anos e 11 meses fica, e o de usuário ativo nunca sai.
- **Texto:** só depois que este job estiver no ar a Privacidade passa de "pelo prazo que a lei exige" para "por 5 anos" (junto do PR 6). O texto não promete o que o código ainda não faz.

**Como ficou (PR 5, fases 3.1 e 3.5):** `AccountDeletionService` (`preview` e `execute`), migration `billing_retained_without_user`, `BillingRetentionService`, e-mail `account-deleted`, testes de integração (usuário completo, conversa sob contato de outro usuário, falha do Asaas aborta, falha de e-mail não desfaz, aviso tardio do PSP, retenção com relógio simulado) e teste de completude do schema. Detalhes e o que ficou fora da exclusão em [011](../011-retencao-e-backups.md#exclusão-de-conta-lgpd). Pontos que o plano não previa:

- O vínculo `subscription_id` do evento de webhook é `SetNull`: a retenção apaga os **eventos antes da assinatura**, senão eles ficam órfãos.
- Aviso tardio do PSP sobre assinatura sem dono: registra a cobrança e nada mais (sem reativar, sem cancelar no Asaas).
- Reembolso de conta excluída continua possível dentro dos 7 dias; o painel mostra "(conta excluída)" e não há e-mail a enviar (`accountDeleted: true`).
- Ficam para o PR 6: telas, exportação, script de último recurso e o ajuste do texto para "5 anos". Fica para o PR 7: Redis.

**Como ficou (PR 6, fases 3.2 e 3.3):** "Privacidade e dados" em Minha Conta (exportar e excluir, com senha e resumo do que sai), `PrivacyController` (`GET /privacy/account/preview`, `POST /privacy/account/delete`, `GET /privacy/export`), `privacy:delete-account` (`preview` por padrão, `--confirm` para executar), e Termos e Privacidade dizendo que dá para excluir e baixar os dados no aplicativo. Decisões que o plano não previa:

- **POST e não DELETE** na exclusão: o cliente HTTP do app não envia corpo em DELETE. **Senha errada é 403**, não 401: o cliente trata 401 como sessão vencida, renova e repete, o que gastaria duas das cinco tentativas.
- **Cliente do Asaas não é apagado se há pagamento nos últimos 7 dias** (o estorno é feito nele). `releaseProviderCustomers`, passada diária no `BillingRetentionService`, apaga depois e também refaz o que o Asaas recusou.
- **Trava da linha do usuário** na transação de exclusão (depois das travas das assinaturas, a mesma ordem do webhook): um checkout concorrente ou é visto pela releitura ou falha por o usuário já não existir.
- **A Privacidade continua dizendo "pelo prazo que a lei exige"**, sem o número: os 5 anos seguem provisórios.
- Exportação: colunas de segredo (`hash`, `token`, `secret`, `password`) nunca saem, e um teste cobre todo modelo classificado. Não há exportação manual por e-mail: quem não entra redefine a senha.

**Aceite da fase:**

- um usuário completo (lançamentos, cartão, fatura, WhatsApp, IA, assinatura no sandbox) é excluído e não sobra nada com o seu `userId` ou telefone;
- os registros de cobrança ficam, sem PII;
- o número e o e-mail podem ser usados num novo cadastro;
- o login e o refresh do usuário excluído falham;
- a assinatura no Asaas está cancelada.

## Fase 4: reajuste de preço (P agora, G se for preciso) ✅ itens 1 e 2 feitos

> **Como ficou (PR 3):** a seção "Mudança de preço" dos Termos agora tem dois parágrafos: o valor contratado não muda enquanto a assinatura estiver ativa e a mudança de preço de plano vale para novas contratações; o reajuste de quem já assina, se vier, tem aviso de `priceChangeNoticeDays`. O texto antigo prometia que "o novo valor vale a partir da renovação seguinte ao aviso", como se o reajuste fosse automático. A tela de planos já tinha um aviso cinza discreto; virou um aviso âmbar que cita quantos assinantes ficam de fora e lembra que o painel não reajusta ninguém. Item 3 continua só como gatilho.

**Hoje:** mudar o preço de um plano em `/ops/planos` vale só para checkouts novos ([ops-plans.service.ts:97](../../apps/api/src/ops/plans/ops-plans.service.ts#L97)). Quem já assina continua pagando o valor contratado, porque o Asaas cobra o que está gravado na assinatura. Ninguém é reajustado sem querer, então o aviso de 30 dias **não é necessário para o que o sistema faz hoje**.

**Entrega (D5):**

1. **Texto.** A seção "Mudança de preço" dos Termos passa a dizer o que acontece de verdade: o preço da assinatura em vigor não muda enquanto ela estiver ativa, e um reajuste futuro só vale com aviso de `priceChangeNoticeDays` e direito de cancelar antes.
2. **Painel.** Ao editar o preço de um plano com assinantes (`subscriptionCount > 0`), a tela avisa: "Vale só para novas contratações. Os assinantes atuais mantêm o valor atual".
3. **Gatilho para a ferramenta completa.** Só quando houver decisão de reajustar quem já assina, abrir um plano próprio com: model `PlanPriceChange` (plano, preço novo, data de vigência ≥ 30 dias), e-mail de aviso aos assinantes ativos, job que na data atualiza a assinatura no Asaas (`PUT /subscriptions/{id}`) e o plano, e cancelamento sem multa até a vigência. Não construir antes: seria código sem uso.

**Aceite:** o texto descreve o comportamento real; a tela de planos não deixa ninguém achar que reajustou os assinantes.

## Ordem e PRs

| PR  | Conteúdo                                                                                                   | Depende de | Tamanho |
| --- | ---------------------------------------------------------------------------------------------------------- | ---------- | ------- |
| 1   | Fase 1: `policy.ts`, `public-plans`, textos interpolados, testes                                           | nada       | P       |
| 2   | Fase 0: rodapé nos e-mails, `Reply-To`, env, doc do processo                                               | PR 1       | P       |
| 3   | Fase 4: texto de reajuste e aviso na tela de planos                                                        | PR 1       | P       |
| 4   | Fase 2: busca de pagamentos, estorno, tela, e-mail, teste no sandbox                                       | PR 1       | M       |
| 5   | Fase 3.1 e 3.5: migration, `AccountDeletionService`, job de retenção, testes de integração e de completude | PR 1       | G       |
| 6   | Fase 3.2 e 3.3: Minha Conta, exportação, script de último recurso, ajuste dos textos                       | PR 5       | M       |
| 7   | Fase 3.4: purga do Redis, se os TTLs justificarem                                                          | PR 5       | P       |

Os PRs 1 a 3 resolvem os pontos 1, 4 e 5 e podem sair já. O 4 cumpre a promessa de 7 dias. O 5 é o serviço de exclusão, ainda sem tela; o 6 entrega a tela em Minha Conta e cumpre a promessa de exclusão.

## Riscos

- **Excluir é irreversível.** Mitigação: senha atual e confirmação explícita na tela, `preview` obrigatório antes de `execute` no script, log de auditoria da exclusão (sem PII), e teste de completude do schema.
- **Cobrança retida sem PII** depende de D1 e de olhar `sanitizedPayload` e `metadata` com cuidado. Cobrir com teste que procura e-mail, CPF e telefone depois da anonimização.
- **Reembolso duplicado** (duplo clique, retry, estorno ainda em andamento): o status local fica `paid` durante o pedido, então a guarda é a auditoria de sucesso mais o erro do Asaas. Testar as duas camadas.
- **Mudar `user_id` para nulo** em `payments` e `subscriptions` pode quebrar consulta que assume `user.email` presente (reconciliação, painel, webhooks). Fazer a busca por usos antes da migration.
- **Texto e código divergirem de novo** depois da fase 1: o teste do web é a guarda. Qualquer mudança de prazo passa por `policy.ts`.

## Fora do escopo

- OTP de telefone, store de refresh token e limpeza de logs da 008: já resolvidos (sessões em banco, `PhoneVerification`) ou tratados na [retenção](../011-retencao-e-backups.md).
- NFS-e, DPAs, SAQ A, plano de incidentes e backup: continuam no [checklist 018](../018-checklist-go-live-billing.md), pois dependem de pessoas e contratos, não de código.
- Reajuste automático de assinantes (fase 4, item 3).
