# Plano: leitura de comprovantes bancários pelo WhatsApp

## Contexto

O fluxo de foto já existe de ponta a ponta. O webhook marca a mensagem como `image` e o consumer de entrada confere vínculo, assinatura e limite diário. Depois baixa a mídia da Meta, manda a imagem ao modelo de visão e publica um job com o lançamento já extraído e confirmação obrigatória ([ADR 0007](../adrs/0007-audio-agrupa-imagem-job-proprio.md)). Cupom de supermercado já funciona bem. Comprovante bancário não, por três motivos:

1. **O prompt de visão é raso.** O [`VISION_SYSTEM_PROMPT`](../../apps/ai-agent/src/services/llm/openai_provider.py) só diz "normalmente expense; income se indicar recebimento". Não fala de Pix recebido, transferência entre contas próprias, boleto, fatura nem agendamento. Os intents `settle_bill`, `pay_invoice` e `unsupported_movement`, que o texto já usa, nunca são sugeridos para foto.
2. **O modelo não sabe quem é o usuário.** O contexto ([`_build_context`](../../apps/ai-agent/src/services/message_processor.py)) leva data, categorias e contas, mas não o nome nem o documento. Num comprovante de Pix, o sentido do dinheiro depende de o usuário aparecer como **pagador** ou como **recebedor**. Sem essa informação o modelo chuta, e o chute padrão é "despesa".
3. **O modelo decide tudo numa resposta só.** Ele lê a imagem e já devolve o `FinancialIntent` final. Quando erra, não dá para saber se leu errado ou interpretou errado, e as regras não têm teste.

Também há problemas que impedem liberar o recurso hoje, mesmo sem a melhoria:

- A ajuda **sempre** promete "foto de comprovante" ([message_processor.py:111](../../apps/ai-agent/src/services/message_processor.py#L111)), mesmo quando a visão não está configurada. Também não existe flag no /ops para desligar o recurso.
- Uma foto que chega com outra confirmação aberta **substitui a pendência sem avisar**. O caminho do comprovante pula a checagem de pendente que o texto faz (`_discarded_notice`). Por isso, duas fotos seguidas deixam só a segunda.
- A visão usa o timeout do texto (30 s), não o `OPENAI_MEDIA_TIMEOUT_SECONDS` (60 s), que hoje só a transcrição usa.
- Responder "não, foi recebido" na confirmação **cancela** o lançamento. `is_negative` é testado antes, e `_apply_corrections` só corrige valor e data, nunca o tipo.

### A ideia central: o modelo lê, o código decide

O layout muda de banco para banco, mas os **campos** são quase sempre os mesmos, porque Pix e boleto seguem padrões do Banco Central: tipo de operação, valor, data, pagador/origem, recebedor/favorecido/beneficiário, instituição e um ID da transação. O modelo de visão lê esses rótulos, não posições na tela.

O plano divide o trabalho em duas etapas:

```
imagem ──► modelo de visão ──► ReceiptReading (o que está escrito, sem interpretar)
                                    │
             identidade do usuário ─┤  (nome, razão social, dígitos do documento)
                                    ▼
                         receipt_interpreter (Python, regras com teste)
                                    │
                                    ▼
                FinancialIntent + pergunta de confirmação que mostra a leitura
```

Ganhos:

- As regras de sentido viram código testável, sem chamar a OpenAI.
- O documento do usuário **nunca vai para a OpenAI**. O comprovante mostra o CPF mascarado (`***.456.789-**`), e a comparação com os dígitos visíveis acontece no agente.
- Quando algo der errado, dá para separar erro de leitura de erro de decisão.
- O ID da transação (o "E2E" do Pix, autenticação ou NSU) permite perceber o mesmo comprovante enviado duas vezes.

Não haverá treino nem fine-tuning de modelo. O "ensino" é feito com vocabulário no prompt, regras em código e uma coleção de comprovantes reais para medir cada mudança.

---

## Decisões (para o Bruno)

1. **Flag do recurso.** ✅ **Adotada a recomendação na Fase 0 (2026-12-01).** Uma flag `whatsapp_receipts`, que nasce desligada e controla a foto inteira (processamento e menção na ajuda). Desligada, a foto recebe uma resposta pedindo para digitar o lançamento, **antes** do download. Assim não há custo.
2. **Foto com outra confirmação aberta.** ✅ **Adotada a recomendação (a) na Fase 0 (2026-12-01):** avisar que a pendência anterior foi deixada de lado, igual ao texto. Alternativa: (b) uma fila de comprovantes que confirma um de cada vez. Ela resolve o caso "mandei 3 fotos", mas exige estado novo, então fica fora deste plano.
3. **Agendamento** ("Pix agendado", "pagamento agendado para 05/12"). ✅ **Decidido (2026-11-30):** lançar com a **data agendada**. A API já deixa em aberto o lançamento único em conta com data futura ([transaction_creator.py](../../apps/ai-agent/src/services/transaction_creator.py), `_is_future`), como faz com "boleto de 300 vence sexta". Assim ele aparece em "a pagar" e recebe baixa quando o dinheiro sair. Na coleção, um agendamento é rotulado pelo sentido (`expense` ou `income`), com `date` = data agendada.
4. **Sentido que não dá para saber** (o usuário não aparece em nenhum dos lados e o comprovante não diz "enviado" nem "recebido"). ✅ **Adotada a recomendação na Fase 2 (2026-12-01):** o agente pergunta em vez de supor despesa. Na Fase 2 a pergunta ainda vem depois do "sim" ("É uma receita ou uma despesa?"); a Fase 3 deixa ela clara logo na primeira mensagem.
5. **Comprovante repetido.** ✅ **Adotada a recomendação na Fase 3 (2026-12-01):** avisar e perguntar. O aviso entra antes da própria confirmação ("⚠️ Esse comprovante já foi lançado em 12/11/2026 (Mercado, R$ 47,50). Se for outro pagamento igual, responda sim; se não, não."), sem uma pergunta a mais.
6. **Onde guardar a coleção de avaliação.** Recomendado: fora do git (pasta ignorada `apps/ai-agent/.eval/`, com cópia num drive privado). Os comprovantes têm nome, documento e valores de terceiros.

---

## Fase 0 — Preparar a liberação (PR pequena, sem mudar a leitura)

✅ **Implementada (2026-12-01)**, depois da Fase 2. Falta só a configuração do Railway, que é manual. Além do planejado:

- Com a flag desligada, a mensagem de boas-vindas (depois da verificação do número) também deixa de citar a foto.
- A resposta para mídia não suportada (vídeo, documento, figurinha) deixou de prometer "foto de comprovante": agora pede texto ou áudio, o que vale com a flag ligada ou desligada.
- A foto no meio de uma **ação** pendente (baixa, fatura, correção) usa o aviso genérico ("Deixei de lado o que estava esperando sua resposta.").
- Métricas novas: `receipt_disabled` e `pending_replaced_by_receipt`.
- **Fora do agente:** a landing page (`components/marketing/chat-flow`) mostra o envio de comprovante ("Encaminhe o comprovante para o Zeloo…") e não depende da flag. Decidir se ela espera a liberação.

### Configuração (Railway, sem código)

- O download e a visão rodam no **consumer de entrada**, ou seja, no serviço `ai-agent-worker` e também no `ai-agent` se `RUN_CONSUMERS_IN_API=true`. Os dois precisam de `LLM_PROVIDER=openai`, `OPENAI_API_KEY`, `WHATSAPP_PROVIDER=cloud-api` e `WHATSAPP_PROVIDER_TOKEN`. O token precisa da permissão `whatsapp_business_messaging`, a mesma do envio.
- Localmente, o `apps/ai-agent/.env` não tem `WHATSAPP_PROVIDER_TOKEN`, por isso toda foto recebe "Não consegui baixar sua mídia". Testar a leitura localmente passa pelo script da Fase 1, não pelo webhook.

### Flag `whatsapp_receipts`

- `packages/shared/src/features.ts`: entra no `FeatureKey`.
- [feature-flags.catalog.ts](../../apps/api/src/feature-flags/feature-flags.catalog.ts): `label: 'Comprovante por foto no WhatsApp'`, `defaultEnabled: false`.
- [features.ts](../../apps/web/src/lib/features.ts): `whatsapp_receipts: []` (o recurso não tem tela no app).
- Agente, [inbound_consumer.py](../../apps/ai-agent/src/consumers/inbound_consumer.py) `_handle_media`: se `kind == "image"` e a flag estiver desligada, responder `RECEIPTS_DISABLED_MESSAGE` logo depois da checagem de vínculo e **antes** de assinatura, limite e download. O caminho legado ([media_processor.py](../../apps/ai-agent/src/services/media_processor.py)) recebe a mesma checagem.
- Ajuda: `_HELP_MEDIA` é dividido. O áudio aparece sempre; "foto de comprovante" só aparece com a flag ligada.

### Pendência substituída sem aviso

- Em `_process` ([message_processor.py](../../apps/ai-agent/src/services/message_processor.py)), no ramo `pre_extracted is not None`: se o estado tiver confirmação aberta e `belongs_to(contact)`, limpar a pendência e prefixar a resposta com `_discarded_notice(state.pending_intent)`, como o ramo `NEW_MESSAGE` já faz.

### Timeout da visão

- ✅ Feito na Fase 2: as duas chamadas de visão passam `timeout=settings.openai_media_timeout_seconds` na própria chamada, como a [transcrição](../../apps/ai-agent/src/services/transcription.py). Por chamada e não com `with_options`, que criaria outro client e quebraria a contagem de tokens do script de avaliação.

---

## Fase 1 — Coleção de avaliação e linha de base

Medir **antes** de mudar o prompt. Sem isso, não dá para saber se a Fase 2 melhorou.

### Coleção

Começar com cerca de 40 comprovantes, cobrindo:

| Grupo                               | Exemplos                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| Pix enviado                         | Nubank, Itaú, Bradesco, BB, Caixa, Inter, Santander, Mercado Pago, PicPay                     |
| Pix recebido                        | pelo menos 4 bancos                                                                           |
| Transferência entre contas próprias | Pix e TED, do usuário para ele mesmo                                                          |
| Boleto e contas de consumo          | luz, água, internet, um tributo (DAS/DARF)                                                    |
| Fatura de cartão                    | paga pelo app do próprio banco e por outro banco                                              |
| Compras                             | cupom fiscal de supermercado, via de maquininha (débito e crédito parcelado)                  |
| Agendamento                         | Pix agendado e boleto agendado                                                                |
| Casos difíceis                      | foto torta ou com reflexo, print cortado, comprovante PJ (CNPJ), imagem que não é comprovante |

Formato, em `apps/ai-agent/.eval/receipts/` (ignorado pelo git). O formato completo está na docstring do script.

- `<nome>.jpg|jpeg|png|webp`: a imagem. O prefixo antes do primeiro `-` vira o banco sugerido (`nubank-pix-1.jpg`).
- `<nome>.json`: `bank`, `group`, `caption` (legenda, se o caso tiver) e `expected`:
  - `outcome`: o que o usuário deveria ver. Valores: `expense`, `income`, `own_transfer`, `settle_bill`, `pay_invoice`, `ask_direction` ou `not_receipt`;
  - `amount`: número ou texto BR;
  - `date`: ISO.
  - Caso com `outcome` nulo ainda não foi rotulado e fica de fora.
- `context.json`: o catálogo que vai no prompt (categorias por tipo, contas e cartões, perfil). Copiar o do usuário real dos comprovantes.
- `identity.json`: a identidade do titular (nomes e documento), usada a partir da Fase 2. Fica só nessa pasta.
- `reports/`: um JSON por execução.

`status` (agendado ou efetuado) e `operation` entram no rótulo na Fase 2, quando a leitura passar a devolvê-los.

### Script `apps/ai-agent/scripts/eval_receipts.py`

```bash
cd apps/ai-agent
.venv\Scripts\python.exe scripts/eval_receipts.py init          # cria a pasta e um .json por imagem sem rótulo
.venv\Scripts\python.exe scripts/eval_receipts.py run --label baseline
.venv\Scripts\python.exe scripts/eval_receipts.py run --model gpt-4o --detail high
```

- `init` é idempotente: cria `context.json`, `identity.json` e um modelo de `.json` para cada imagem nova, sem sobrescrever nada.
- `run` roda cada imagem pelo caminho da produção. Antes da Fase 2 é `classify_image`, que dá a linha de base; depois será `read_receipt` + `receipt_interpreter`. O `FinancialIntent` lido vira um `outcome` com as mesmas regras do fluxo atual (`outcome_of_intent`).
- Mostra:
  - acerto de resultado, valor e data;
  - **erros graves**: sentido invertido (despesa ↔ receita) e lançamento indevido (lançou o que não era comprovante ou era transferência própria);
  - acerto por grupo e por banco;
  - lista dos erros, com o que era esperado e o que foi lido;
  - tokens por imagem (do `usage` da resposta), latência média e p95, e custo.
- O custo usa uma tabela no script (`PRICES`, conferir com a tabela atual da OpenAI) ou `--price-in`/`--price-out`.
- `--model` e `--detail low|high|auto` comparam modelos e o nível de detalhe da imagem. Para o `--detail` funcionar, o provider passou a mandar `detail` (configuração `OPENAI_VISION_DETAIL`, padrão `auto`, igual ao comportamento anterior).
- `--only` (filtro no nome do arquivo), `--group` e `--concurrency` (padrão 3).
- Chama a OpenAI de verdade, então é pago. O placar tem teste próprio (`tests/test_eval_receipts.py`), sem rede.

### Metas para liberar (ajustáveis depois da linha de base)

- Sentido (despesa, receita ou transferência própria) correto em **≥ 95%** dos legíveis, e **nenhum** sentido invertido sem pergunta. Errar o sentido é pior que perguntar.
- Valor correto em ≥ 98% e data em ≥ 95%.
- Imagem que não é comprovante nunca vira lançamento.

---

## Fase 2 — Leitura estruturada e decisão em código

✅ **Implementada (2026-12-01).** Ver [ADR 0025](../adrs/0025-comprovante-modelo-le-codigo-decide.md). Diferenças em relação ao que estava planejado:

- A rota de identidade devolve uma **lista** de documentos (`documents`), não um só.
- A leitura antiga (`extract_intent_from_image`) **fica** por uma release, atrás de `RECEIPT_READER=legacy`. Serve de rollback sem deploy e de linha de base no script de avaliação (`--reader legacy`).
- O `card_name` da fatura é escolhido pelo modelo na lista de cartões do usuário, não pela instituição do beneficiário no código.
- Regras a mais: pagador e recebedor com o mesmo nome contam como transferência própria mesmo sem identidade; depósito e saque também. Se o documento ou o nome provam que o usuário não está em nenhum dos lados, o agente pergunta em vez de seguir o rótulo "enviado".
- Só a transferência própria ganha texto antes da resposta (`response_prefix`). Baixa e fatura já mostram o que vão fazer na pergunta do `action_processor`.
- O caminho legado do pipeline (`MESSAGE_PIPELINE=legacy`) usa a mesma leitura.

Teste de fumaça com 5 comprovantes sintéticos (Pix enviado, Pix recebido, TED entre contas próprias, boleto da Copel e Pix agendado; `gpt-4o-mini`, detalhe `auto`):

| Leitor       | Resultado certo | Valor | Data | Erros                                                                                                              |
| ------------ | --------------- | ----- | ---- | ------------------------------------------------------------------------------------------------------------------ |
| `legacy`     | 3/5             | 5/5   | 4/5  | lançou a TED própria como despesa; boleto virou gasto novo em vez de baixa; agendamento lançado com a data de hoje |
| `structured` | 5/5             | 5/5   | 5/5  | —                                                                                                                  |

Custo por imagem igual nos dois (~16 mil tokens de entrada, US$ 0,0025). Cinco imagens sintéticas não substituem a coleção real: a liberação continua dependendo das metas da Fase 1.

### API (`apps/api`)

- Rota interna `GET internal/users/:userId/identity`, no controller interno existente, com `InternalApiKeyGuard` e `assertCanUseProduct`. Devolve `{ names: string[], documents: string[] }` (documentos só com dígitos):
  - pessoa física: `[user.name]` e o CPF (`IndividualProfile.cpf`);
  - pessoa jurídica: `[user.name, companyName, tradeName]`, sem repetir, e o CNPJ.
- Fica fora do `findContactByPhone` de propósito: o contato vai junto da confirmação pendente no Redis, e o documento não deve ir para lá.

### Agente (`apps/ai-agent`)

**Schema novo** `schemas/receipt_reading.py`, `ReceiptReading`. Registra só o que está escrito, sem interpretar:

- `is_receipt: bool`
- `operation`: `pix`, `ted_doc`, `internal_transfer`, `boleto`, `utility_bill` (convênio, consumo ou tributo), `card_invoice`, `card_purchase`, `store_receipt` (cupom fiscal), `deposit`, `withdrawal` ou `other`
- `operation_label`: o título como aparece ("Comprovante de Pix enviado")
- `direction_label`: `sent`, `received` ou `unknown`, **só** se o comprovante disser ("enviado", "você recebeu")
- `status`: `completed`, `scheduled` ou `unknown`; `scheduled_date`
- `amount`, `date`, `due_date`
- `payer` e `payee`: `{ name, document_masked, institution }`
- `merchant`, `card_last_digits`, `installments`
- `transaction_id`: E2E, autenticação ou NSU, como aparece
- `category_name` e `account_name`: escolhidos nas listas do usuário, como hoje
- `legibility`: 0 a 1

**Provider** ([openai_provider.py](../../apps/ai-agent/src/services/llm/openai_provider.py)): `read_receipt(image, mime, caption, context) -> ReceiptReading`, com um prompt novo (`RECEIPT_READING_PROMPT`). Esse prompt:

- não tem regras por banco, e sim o **vocabulário**: "Pix enviado/recebido", "Favorecido", "Beneficiário", "Pagador", "Origem/Destino", "Agendado", "Convênio", "Autenticação", "ID da transação";
- manda copiar nomes e documentos **como estão**, inclusive os asteriscos, e deixar nulo o que não está legível;
- não recebe a identidade do usuário.

`extract_intent_from_image` fica atrás de `RECEIPT_READER=legacy` por uma release e depois sai.

**Interpretador** `services/receipt_interpreter.py`, funções puras:

- `party_is_user(party, identity) -> bool | None`:
  - O documento tem precedência. Os dígitos visíveis do mascarado precisam bater posição a posição com algum dos `documents`, com pelo menos 5 dígitos visíveis. Se baterem, `True`; se divergirem, `False`. Um CPF contra um usuário que só tem CNPJ (ou o contrário) é `False`.
  - Sem documento legível, compara o nome normalizado (sem acento, maiúsculas): primeiro nome e mais um nome ou inicial ("BRUNO F SILVA"). Os bancos truncam nomes.
  - Sem dados suficientes, `None`.
- `to_intent(reading, identity, caption, context) -> Interpretation` (resultado, intent e texto antes da resposta), aplicando estas regras em ordem:

| #   | Condição                                                                    | Resultado                                                                                                                          |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `is_receipt` falso ou sem valor                                             | fallback atual (`IMAGE_FALLBACK`)                                                                                                  |
| 2   | legenda fala de dinheiro entre contas ("pra minha conta", "aporte")         | `unsupported_movement`                                                                                                             |
| 3   | `card_invoice`                                                              | `pay_invoice`, com o `card_name` lido                                                                                              |
| 4   | pagador **e** recebedor são o usuário, ou a mesma pessoa; depósito ou saque | `unsupported_movement`                                                                                                             |
| 5   | legenda com tipo explícito ("recebi", "paguei")                             | vale a legenda                                                                                                                     |
| 6   | recebedor é o usuário                                                       | receita (`create_transaction`)                                                                                                     |
| 7   | pagador é o usuário                                                         | despesa; `boleto` e `utility_bill` viram `settle_bill` (sem conta parecida em aberto, o `action_processor` cai em lançamento novo) |
| 8   | o usuário comprovadamente não está em nenhum dos lados                      | perguntar o sentido (decisão 4)                                                                                                    |
| 9   | `direction_label` `received` / `sent`                                       | receita / despesa (ou `settle_bill`)                                                                                               |
| 10  | `boleto`/`utility_bill`; `card_purchase`/`store_receipt`                    | `settle_bill`; despesa                                                                                                             |
| 11  | nada acima                                                                  | perguntar o sentido (decisão 4)                                                                                                    |
| —   | `status = scheduled`                                                        | `transaction_date` = `scheduled_date` (nasce em aberto se futura)                                                                  |

- A categoria lida só vale se for do grupo do tipo decidido (despesa ou receita).
- Compra parcelada na maquininha vira `parcelado` com as parcelas lidas.
- `pay_invoice` e `settle_bill` com `whatsapp_payments` desligada seguem o comportamento atual do texto.

**Onde entra:**

- [inbound_consumer.py](../../apps/ai-agent/src/consumers/inbound_consumer.py) busca a identidade junto do contexto, só para imagem. Ela vive só durante a mensagem: não vai para o job, para o Redis nem para o log.
- [media_resolver.py](../../apps/ai-agent/src/services/media_resolver.py) `interpret_image` chama `read_receipt` e depois `to_intent` (ou a leitura antiga, com `RECEIPT_READER=legacy`). O `MediaResolution` ganha `response_prefix` e `receipt`.
- O `ProcessingJobV1` ganha `receiptReading` (opcional), e o job leva `responsePrefix`.
- `pay_invoice`, `settle_bill` e `unsupported_movement` já passam por `handle_intent` antes do `force_confirm`. As duas ações confirmam no `action_processor` ([ADR 0024](../adrs/0024-agente-age-sobre-lancamentos-existentes.md)). A transferência própria recebe "Li o comprovante: é dinheiro entre contas suas." antes do `UNSUPPORTED_MOVEMENT_MESSAGE`.
- O `ReceiptReading` vai no `extractedPayload` da extração (campo `receipt`), para auditoria e para comparar depois com o que o usuário confirmou. Ele tem dados de terceiros, como o `rawInput` de texto já tem, e segue a mesma retenção ([docs/011](../011-retencao-e-backups.md)).
- Métricas novas: `receipt_outcome_<resultado>` e `receipt_identity_unavailable` (a API não respondeu a identidade; a leitura segue só com os rótulos).

### Testes

- `tests/test_receipt_interpreter.py`: cada regra da tabela, documento mascarado (com `*` e `•`), nome truncado ou abreviado, homônimo com documento diferente, empresa por CNPJ, legenda vencendo a inferência, agendamento e categoria do grupo errado.
  - CPF e CNPJ de teste são **gerados por função** dentro do teste. O hook do repositório recusa CPF válido escrito literalmente.
- `tests/test_media_resolver.py`: leitura estruturada, fallbacks e rollback para `legacy`.
- `tests/test_inbound_consumer.py`: a identidade vai ao resolvedor, mas não ao job publicado.
- `tests/test_processing_consumer.py`: a leitura chega à extração; a transferência própria explica e não lança.
- API: `internal.service.spec.ts` cobre pessoa física, jurídica, sem assinatura e usuário inexistente.
- `scripts/eval_receipts.py` ganha `--reader`, lê `identity.json` e mede `status` e `operation` quando o rótulo os tiver.

---

## Fase 3 — Confirmação clara e comprovante repetido

✅ **Implementada (2026-12-01).** Diferenças em relação ao que estava planejado:

- **A correção vale também para o texto.** Qualquer "Confirma?" passa a aceitar o sentido na resposta ("é receita", "foi recebido", "saiu", "entrou"). Um "não" acompanhado de correção ("não, foi recebido", "não, foi 45") ajusta o lançamento e pergunta de novo com o resumo corrigido ("Corrigi: receita de R$ 150,00 em 28/11/2026 (Joao Teste). Confirma o lançamento?"). Antes, cancelava. Um "não" sozinho continua cancelando. Mudar o sentido tira a categoria lida, que era do outro grupo.
- **Sentido incerto:** a pergunta vem na primeira mensagem ("…mas não sei se o dinheiro saiu ou entrou na sua conta. Foi uma despesa ou uma receita?"). A resposta "despesa" ou "receita" vale como correção e confirmação.
- **A referência viaja com a pendência.** O "sim" chega num job sem a leitura, então a referência fica no estado da conversa (`receiptRef`, opcional; estado antigo continua legível) e vai para a extração **confirmada**, que é a que a API consulta.
- **Sem ID da transação legível**, a referência é uma impressão (SHA-256) de valor, data e recebedor.
- **Baixa e fatura:** a referência fica na ação pendente. A baixa concluída grava uma extração confirmada ligada ao lançamento baixado, e o "não" à oferta de baixa leva a referência ao lançamento novo. **Limitação:** o pagamento de fatura não grava a referência (a resposta da API não traz o lançamento criado); mandar de novo o comprovante de uma fatura já paga encontra a fatura quitada.
- **Não feitos:** `receipt_party_matched_by_document` e `receipt_party_matched_by_name`. O resultado por foto (`receipt_outcome_*`) e as correções (`receipt_corrected_on_confirm`) já mostram onde a leitura erra.
- **Prompt:** a leitura não usa mais "Outros" como categoria padrão, como o prompt de texto.

**Revisão das Fases 0 a 3 (`/code-review`, 2026-12-01).** Corrigido na mesma PR:

1. A referência do comprovante só segue quando a resposta completa a própria pendência. Um lançamento novo no meio da pergunta não herda o comprovante.
2. **Correção só com sentido explícito** (`reply_parsers.parse_direction`): "recebido", "entrou", "saiu", "paguei". "Pagamento", "compra" e "venda" descrevem, não corrigem. Mudar o sentido sempre mostra o resumo antes de gravar, mesmo com "sim".
3. **"Não" só corrige no formato "não, foi X"** (`negated_correction`). "Não, já lancei ontem" cancela.
4. **Retenção:** o job diário também tira `extracted_payload.receipt` (dados de terceiros) depois de 90 dias ([docs/011](../011-retencao-e-backups.md)), com teste de integração.
5. **Identidade vence a legenda:** a legenda só decide quando o documento ou o nome não provam de que lado o usuário está, e só com sentido explícito.
6. **Juros, tarifa e rendimento na legenda não são movimentação**, como no texto. Movimentação dita pela legenda responde "Li o comprovante." em vez de afirmar "entre contas suas".
7. **Baixa e fatura levam a referência** (ver acima).
8. **Retry do mesmo comprovante:** a pergunta aberta do mesmo comprovante é refeita sem o aviso "Deixei de lado".
9. **Data do aviso de repetido em Brasília**, não em UTC.

### A confirmação mostra a leitura

- `build_confirmation_question` passa a usar a leitura:
  - "Li um **Pix enviado para JOÃO SILVA**: despesa de R$ 150,00 em 28/11, categoria Transferências. Confirma? (sim/não)"
  - "Li um **Pix recebido de MARIA LTDA**: receita de R$ 2.000,00 em 27/11…"
  - "Li um **boleto da COPEL**…", seguido da pergunta da baixa feita pelo `action_processor`.
- Na resposta à confirmação, aceitar correção de **sentido**: "não, foi recebido", "é receita", "é despesa". Hoje um "não" na frente cancela. Com o campo `FIELD_CONFIRM` e uma origem comprovante, uma resposta negativa que traga tipo, valor ou data aplica a correção e pergunta de novo, em vez de cancelar.

### Comprovante repetido

- **API:** coluna nova `receipt_ref` (nullable) em `AiExtractedTransaction`, com índice em `(user_id, receipt_ref)`. O `POST internal/ai-events` passa a aceitar `receiptRef`. Rota `GET internal/users/:userId/receipts/:ref` devolve a extração **confirmada** com esse ref (data, descrição, valor) ou 404.
- **Agente:** `receiptRef` = `transaction_id` normalizado (sem espaços e pontuação). Sem ID, usa valor + data + documento mascarado do recebedor. Antes de perguntar, consulta a rota; se achar, aplica a decisão 5.

### Métricas

Novos contadores em [metrics.py](../../apps/ai-agent/src/services/metrics.py):

- `receipt_operation_<operation>`
- `receipt_direction_unknown`
- `receipt_party_matched_by_document` e `receipt_party_matched_by_name`
- `receipt_duplicate`
- `receipt_corrected_on_confirm`: o usuário corrigiu o sentido, o valor ou a data. É o melhor sinal de erro em produção.

---

## Fora do escopo

- **Comprovante em PDF** (`type=document`). Muitos apps de banco compartilham assim. Fica para o próximo plano: o PDF vira imagem ou texto e passa pelo mesmo `ReceiptReading` e `receipt_interpreter`.
- Guardar a imagem do comprovante anexada ao lançamento.
- Fila de várias fotos confirmadas uma por vez (decisão 2, alternativa b).
- Fine-tuning de modelo. Só faria sentido se prompt e regras pararem de melhorar na avaliação e houver centenas de exemplos rotulados.

---

## Arquivos principais

| Arquivo                                                 | Fase | Mudança                                                         |
| ------------------------------------------------------- | ---- | --------------------------------------------------------------- |
| `packages/shared/src/features.ts`                       | 0    | `whatsapp_receipts`                                             |
| `apps/api/src/feature-flags/feature-flags.catalog.ts`   | 0    | entrada da flag                                                 |
| `apps/web/src/lib/features.ts`                          | 0    | `whatsapp_receipts: []`                                         |
| `apps/ai-agent/src/consumers/inbound_consumer.py`       | 0, 2 | checagem da flag; identidade para imagem                        |
| `apps/ai-agent/src/services/message_processor.py`       | 0, 3 | ajuda por flag; aviso de pendência; correção de sentido         |
| `apps/ai-agent/src/services/llm/openai_provider.py`     | 0, 2 | timeout de mídia; `read_receipt` e prompt novo                  |
| `apps/ai-agent/scripts/eval_receipts.py`                | 1    | novo                                                            |
| `apps/ai-agent/src/schemas/receipt_reading.py`          | 2    | novo                                                            |
| `apps/ai-agent/src/services/receipt_interpreter.py`     | 2    | novo                                                            |
| `apps/ai-agent/src/services/media_resolver.py`          | 2, 3 | leitura + interpretação; confirmação nova; consulta de repetido |
| `apps/api/src/internal/` (controller e service)         | 2, 3 | rotas `identity` e `receipts/:ref`; `receiptRef` em `ai-events` |
| `apps/api/prisma/schema.prisma` + migration             | 3    | `receipt_ref` em `ai_extracted_transactions`                    |
| `docs/adrs/0025-comprovante-modelo-le-codigo-decide.md` | 2    | novo                                                            |

---

## Verificação (em cada fase)

- `pnpm lint`, `pnpm format:check` (só nos arquivos alterados) e testes da API (`pnpm --filter @financial-vellun/api test`).
- Agente: `.venv\Scripts\python.exe -m pytest -q` em `apps/ai-agent`.
- Fases 1 a 3: rodar `scripts/eval_receipts.py` na coleção e anexar o resumo (acerto por campo, custo médio) na descrição da PR. A Fase 2 só entra se bater as metas da Fase 1.
- Liberação: as flags são globais ([ADR 0023](../adrs/0023-feature-flags-globais.md)). Por isso, ligar `whatsapp_receipts` num horário de pouco uso, testar com o próprio número (um Pix enviado, um recebido, um boleto, uma transferência própria) e acompanhar `vision_fail`, `receipt_direction_unknown` e `receipt_corrected_on_confirm` nos primeiros dias. Se algo der errado, desligar a flag no /ops, sem deploy.
