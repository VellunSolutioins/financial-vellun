# Atendimento: a caixa contato@zeloo.app.br e os pedidos de titular

Procedimento de quem lê a caixa `contato@zeloo.app.br`. Os Termos e a Política de
Privacidade prometem resposta a pedidos de titular (LGPD) em até **15 dias**
(`BILLING_POLICY.privacyResponseDays` em `packages/shared/src/policy.ts`) e
reembolso integral em até **7 dias** após o pagamento
(`BILLING_POLICY.refundWindowDays`). Este documento diz quem faz o quê para
cumprir isso.

Plano de origem: [022](plans/022-pendencias-operacionais-cobranca.md), fase 0.

## Onde o e-mail chega

- **Endereço público:** `contato@zeloo.app.br`. Aparece no rodapé do site, nos
  Termos, na Política de Privacidade e no rodapé dos e-mails do sistema.
- **Respostas a e-mails do sistema:** o remetente deles é `nao-responda@`, mas o
  `Reply-To` aponta para `contato@` (variável `MAIL_REPLY_TO`; vazia = o
  padrão `contato@zeloo.app.br`). Quem responde a um aviso de senha ou de troca
  de e-mail cai na mesma caixa.

## Quem lê e quando

| Papel       | Quem                                   | O que faz                                                                |
| ----------- | -------------------------------------- | ------------------------------------------------------------------------ |
| Responsável | Bruno Eduardo Faboci (encarregado/DPO) | Lê a caixa **todo dia útil**, responde ou delega, fecha o prazo          |
| Substituto  | _a definir pelos sócios_               | Lê a caixa quando o responsável estiver ausente por mais de 2 dias úteis |

Rotina diária (5 minutos quando não há nada):

1. Abrir a caixa e a pasta de spam.
2. Classificar cada e-mail: **dúvida**, **reembolso**, **exclusão de conta**,
   **dados pessoais (acesso, correção, portabilidade)**, **cobrança errada**,
   **outro**.
3. Pedido que tem prazo (reembolso, exclusão, dados) entra na planilha abaixo
   **no mesmo dia**, com a data-limite calculada.
4. Responder a confirmação de recebimento no mesmo dia (modelos abaixo).

## Planilha de prazos

Enquanto não há tela para isso (fase 3 do plano 022), o controle é uma
planilha com uma linha por pedido:

| Coluna          | Conteúdo                                                              |
| --------------- | --------------------------------------------------------------------- |
| Recebido em     | data do primeiro e-mail do pedido                                     |
| Prazo           | recebido + 15 dias corridos (reembolso: ver a regra de 7 dias abaixo) |
| Tipo            | reembolso · exclusão · acesso · correção · portabilidade · outro      |
| E-mail da conta | o e-mail cadastrado no Zeloo                                          |
| Identidade      | conferida em (data) · como                                            |
| Situação        | aberto · aguardando titular · feito · recusado (com motivo)           |
| Respondido em   | data da resposta final                                                |

Olhar a coluna **Prazo** todo dia. Pedido a 3 dias do prazo sobe para o topo.

## Conferir quem pede

Antes de entregar dados, excluir conta ou estornar um pagamento, é preciso saber
que quem escreve é o dono da conta.

- **Regra padrão:** o pedido tem de vir **do e-mail cadastrado na conta**. É o
  mesmo canal que já recebe a recuperação de senha.
- Veio de outro endereço: responder **para o e-mail cadastrado** (não para o
  remetente) pedindo que o pedido seja repetido de lá. Nunca anexar dados nessa
  resposta.
- Dúvida persistente (conta com e-mail trocado há pouco, pedido incomum): pedir
  confirmação por um segundo meio já associado à conta, como o número de WhatsApp
  vinculado (só os 4 últimos dígitos, nunca o número inteiro na mensagem).
- Não pedir cópia de documento: a conta já tem canal verificado, e coletar RG ou
  CPF a mais só cria um dado novo para proteger.

## Modelos de resposta

Ajuste o nome e o que for específico. Todas assinam como "Equipe Zeloo".

### Confirmação de recebimento (qualquer pedido com prazo)

> Olá, {nome}.
>
> Recebemos o seu pedido em {data}. Vamos responder em até 15 dias, até
> {data-limite}. Se precisarmos de algo de você, avisamos por aqui.
>
> Equipe Zeloo

### Reembolso (dentro de 7 dias do pagamento)

Dentro do prazo, o cliente pode pedir sozinho em Minha Conta, Assinatura, ao
cancelar (só na primeira cobrança paga da conta); ele recebe o e-mail automático
e não precisa de resposta. Chegam por e-mail os pedidos de quem reassinou ou
regularizou um pagamento, de quem já teve um reembolso, de quem não consegue
entrar ou de quem prefere escrever: responda e estorne como abaixo.

> Olá, {nome}.
>
> O seu pagamento de {valor}, feito em {data}, está dentro dos 7 dias de
> arrependimento. Pedimos o reembolso integral hoje. O valor volta pela mesma
> forma de pagamento e o prazo para aparecer depende do cartão ou do banco
> (cartão costuma levar até duas faturas). A assinatura é cancelada junto.
>
> Equipe Zeloo

**Como fazer o estorno:** no painel `/ops`, em **Reembolsos** (só `ops_admin`).
Busque pelo e-mail do cliente (exige a permissão de dados sensíveis) ou pelo id
do pagamento, confira o selo "dentro/fora dos 7 dias" e clique em **Reembolsar**.
A tela pede uma justificativa, que fica na auditoria, e avisa o cliente por e-mail.

O estorno é **total** e só **pede** o reembolso ao Asaas: o status do pagamento e
o cancelamento da assinatura mudam quando o Asaas conclui (o webhook
`PAYMENT_REFUNDED`), em alguns dias. Até lá o cliente continua com acesso. Se a
tela mostrar "O estorno já foi pedido", não repita: aguarde. Se o Asaas não
responder, confira no painel do Asaas se o estorno foi criado antes de tentar de
novo. Estorno parcial não existe na tela; se for preciso, é no painel do Asaas.
Pedido do cliente que o Asaas não respondeu fica "em conferência": a cada 10
minutos o sistema pergunta ao Asaas e confirma, aplica o estorno concluído ou,
passados 30 minutos sem estorno lá, pede o estorno de novo (mesmo que os 7 dias
já tenham passado: o cliente pediu dentro do prazo).

Erros no log que pedem ação no painel do Asaas:

- `Estorno do pagamento ... liberado`: o Asaas recusou a nova tentativa, ou
  desfez um estorno aceito. O cliente não recebe aviso; faça o estorno pelo
  `/ops` ou pelo painel e responda o cliente.
- `continua sem resposta do PSP`: confira se o Asaas está no ar.
- `pedido há mais de 10 dias`: o estorno não conclui; confira no painel.
- `cancelada aqui, mas não no PSP`: cancele no Asaas a assinatura citada, senão
  ela continua cobrando.

Fora dos 7 dias:

> Olá, {nome}.
>
> O seu pagamento foi feito em {data}, depois dos 7 dias de arrependimento,
> então não conseguimos um reembolso integral. O que podemos fazer é cancelar a
> assinatura agora, para que não haja nova cobrança. O acesso continua até o fim
> do período já pago.
>
> Equipe Zeloo

### Exclusão de conta

**Quem consegue entrar** (o caminho normal, resposta-modelo 1):

> Olá, {nome}.
>
> Você mesmo exclui a conta, em poucos cliques: entre no aplicativo, vá em
> Minha Conta, role até "Privacidade e dados" e escolha "Excluir minha conta".
> Lá você também pode baixar uma cópia dos seus dados antes. A exclusão cancela
> a assinatura na hora e não dá para desfazer. Se quiser o reembolso dos
> primeiros 7 dias, peça antes de excluir.
>
> Equipe Zeloo

**Quem esqueceu a senha** (resposta-modelo 2): orientar "Esqueci minha senha" na
tela de login e depois o caminho acima. Cabe no prazo de 15 dias e dispensa
verificar identidade à mão.

**Último recurso (resposta-modelo 3)**, só quando a pessoa não consegue entrar nem
redefinir a senha:

> Olá, {nome}.
>
> Vamos excluir a sua conta. Isso apaga os seus lançamentos, contas, categorias
> e o vínculo do WhatsApp, e não dá para desfazer. Os registros de cobrança
> ficam guardados pelo prazo que a lei exige, sem ligação com o seu nome.
> Sem resposta sua até {data-limite}, seguimos com a exclusão.
>
> Equipe Zeloo

**Como fazer:** conferir que o pedido veio do **e-mail cadastrado** e rodar, no banco de
produção (console do Railway, com `DATABASE_URL`, `ASAAS_*` e `MAIL_PROVIDER=resend`
no ambiente):

```
pnpm --filter @financial-vellun/api privacy:delete-account -- --email x@y.com
pnpm --filter @financial-vellun/api privacy:delete-account -- --email x@y.com --confirm --requested-by "seu nome"
```

O primeiro só mostra o que seria apagado (contagens, sem dado pessoal) e o banco alvo;
o segundo exclui. Sem o ambiente do Asaas, a exclusão falha antes de tocar em
qualquer dado. **Não fazer por SQL direto**: parte dos dados sobrevive à exclusão do
usuário e a cobrança não pode ser apagada. O resultado fica no log `account_deleted`
(sem dado pessoal) e o titular recebe o e-mail de confirmação.

### Acesso, correção ou portabilidade dos dados

> Olá, {nome}.
>
> Em anexo (ou: no link abaixo, válido por 7 dias) estão os dados que temos
> sobre a sua conta: cadastro, contas, categorias e lançamentos, em formato
> aberto (CSV/JSON). Se algum dado estiver errado, diga qual e corrigimos.
>
> Equipe Zeloo

Quem consegue entrar baixa os dados sozinho: Minha Conta, "Privacidade e dados",
"Baixar meus dados" (arquivo JSON). Quem não consegue, redefine a senha pelo
"Esqueci minha senha" e segue o mesmo caminho. Não há exportação manual pelo
e-mail: se a pessoa não puder nem redefinir a senha, levar o caso ao responsável
técnico antes de enviar qualquer dado, e **enviar só para o e-mail cadastrado**.

### Cobrança errada ou em duplicidade

> Olá, {nome}.
>
> Vimos o seu caso: {o que aconteceu}. {Estornamos o valor de X / Corrigimos a
> assinatura}. Se algo continuar diferente do que você esperava, é só responder.
>
> Equipe Zeloo

**Atenção ao estornar uma cobrança em duplicidade:** estornar o pagamento **mais
recente** da assinatura cancela a assinatura quando o estorno conclui (é a regra
do webhook, a mesma do estorno feito direto no Asaas). A tela de Reembolsos diz
no modal se este é o caso. Para devolver só a cobrança repetida **sem** cancelar,
estorne a mais antiga: estornar uma cobrança que não é a mais recente não cancela
nada. Se as duas forem iguais e recentes, avise o cliente antes que a assinatura
será cancelada e precisará ser contratada de novo.

### Dúvida geral

Responder em até 2 dias úteis, sem prazo legal. Se a dúvida for um bug, abrir
tarefa e avisar a pessoa quando for resolvido.

## O que fica registrado

Pedido atendido vai para a planilha com a data da resposta final. Se um pedido
for recusado (por exemplo, dado que a lei obriga a manter), a resposta explica o
motivo em linguagem simples e cita o prazo de guarda.

## Entrega de e-mail (DNS de zeloo.app.br)

Conferido em 2026-12-12 (consulta de DNS):

| O quê                 | Estado                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------- |
| Receber em `contato@` | MX do domínio aponta para o Zoho Mail; SPF do domínio raiz inclui `zohomail.com`          |
| Enviar pelo Resend    | DKIM em `resend._domainkey` e SPF/MX de retorno em `send.zeloo.app.br`, separados do raiz |
| DMARC                 | `v=DMARC1; p=none;` **sem endereço de relatório (`rua`)**                                 |

Receber (Zoho, raiz) e enviar (Resend, subdomínio `send`) não disputam o mesmo
SPF, então um não atrapalha o outro. O DMARC em `p=none` funciona, mas ninguém
vê se alguém está se passando pelo domínio.

Melhoria sugerida (no Registro.br, mexe só no prefixo `_dmarc`): acrescentar
`rua=mailto:contato@zeloo.app.br` (ou uma caixa só para relatórios, que são
muitos e em XML) e, depois de algumas semanas sem falsos positivos, subir a
política para `quarantine`.

## Teste de ponta a ponta (fazer uma vez após o deploy)

1. De um e-mail de fora (Gmail), enviar uma mensagem para `contato@zeloo.app.br`
   e conferir que chega, fora do spam.
2. Pedir uma redefinição de senha para uma conta de teste com e-mail Gmail e
   conferir: o e-mail chega, **fora do spam**, com o rodapé "Dúvidas? Escreva
   para contato@zeloo.app.br".
3. Clicar em **Responder** nesse e-mail e conferir que o destinatário já vem
   preenchido com `contato@zeloo.app.br`; enviar e conferir que chega na caixa.

Se algum dos três falhar, não divulgar o produto para clientes pagantes: o
prazo de 15 dias só vale se o pedido chegar.
