# 0025 — Comprovante: o modelo lê, o código decide

- **Status:** Aceito
- **Data:** 2026-12-01

## Contexto

O agente recebe foto de comprovante pelo WhatsApp. Até aqui, o modelo de visão lia a
imagem e já devolvia o lançamento final (`FinancialIntent`) numa resposta só. Cupom de
supermercado saía certo. Comprovante bancário, não: o prompt só dizia "normalmente
despesa", e o modelo não sabia quem é o usuário. Num Pix, o sentido do dinheiro depende
de o usuário ser o **pagador** ou o **recebedor**. Sem saber isso, o modelo chutava.

Quando errava, não dava para saber se tinha lido errado ou interpretado errado, e as
regras de interpretação não tinham teste.

## Decisão

**Duas etapas** ([plano 021](../plans/021-leitura-de-comprovantes.md)):

1. O modelo de visão só **transcreve** o comprovante num `ReceiptReading`: tipo de
   operação, pagador, recebedor (nome e documento mascarado, como aparecem), valor,
   datas, status (efetuado ou agendado), ID da transação. Ele recebe o catálogo do
   usuário para sugerir categoria e conta, mas **não** a identidade.
2. O `receipt_interpreter`, em Python, decide o lançamento comparando pagador e
   recebedor com a identidade do usuário (`GET internal/users/:id/identity`: nomes e
   dígitos do CPF/CNPJ). O documento decide quando é legível; senão, o nome.

**A identidade do usuário não sai do agente.** Ela não vai para a OpenAI, para o job
publicado no broker, para o Redis nem para o log. Vive só durante a mensagem.

**Quando não dá para saber o sentido, o agente pergunta** em vez de supor despesa.

**Rollback sem deploy:** `RECEIPT_READER=legacy` volta à leitura antiga por uma release,
no padrão da [ADR 0009](0009-rollout-por-flag-message-pipeline.md).

## Consequências

**Ganhos**

- As regras de sentido viram código com teste, sem depender da OpenAI.
- Um erro mostra se foi de leitura ou de decisão: a leitura bruta fica na extração
  registrada (`extractedPayload.receipt`).
- O ID da transação lido permite, depois, perceber o mesmo comprovante enviado duas vezes.
- Trocar de modelo de visão não muda as regras.

**Custos**

- Uma chamada a mais à API principal por foto (a identidade).
- A leitura bruta guarda nomes e documentos mascarados de terceiros na extração, como o
  texto das mensagens já guarda. Segue a mesma retenção.
- Duas leituras convivem até a antiga sair.

## Alternativas consideradas

- **Mandar a identidade para o modelo decidir.** Mais simples, mas leva o CPF do usuário
  à OpenAI e mantém a decisão sem teste.
- **Treinar (fine-tuning) um modelo.** Exige centenas de comprovantes rotulados e não
  resolve a falta da identidade. Fica para quando prompt e regras pararem de melhorar.
- **Regras por layout de banco.** Quebram a cada mudança visual de um app de banco. Os
  rótulos (pagador, recebedor, favorecido) se repetem entre bancos.
