# Plano: sessão do usuário (segurança, expiração e retenção)

Data: 30/11/2026. **Base: `main`** depois do merge do PR #52.
Escopo: sessão do produto (`apps/api/src/auth`, `apps/web`). A sessão do painel `/ops` entra só
no item de cookies (Fase 4).

> ## Status (30/11/2026)
>
> - **Fase 1:** implementada no PR #53 (`feat/sessao-fase1`).
> - **Fase 2:** 2.1 e 2.2 implementadas no PR #54. A 2.3 (opcional) ficou para depois.
> - **Fase 3:** implementada no PR #55.
> - **Fase 4:** implementada no PR #56 (`CSRF_COOKIE_DOMAIN=zeloo.app.br` na API, no Railway).
> - **Fase 5:** lista de aparelhos conectados implementada na branch `feat/sessao-fase5`. A cidade
>   pelo IP e o segundo fator ficaram de fora (ver abaixo).
> - **Revisão das fases 1 a 5** (01/12/2026), corrigida na mesma branch:
>   - errar a senha atual em Minha Conta desconectava a pessoa (Fase 1): a API responde 401 a
>     "senha atual incorreta", e o web tratava todo 401 que sobrava depois da renovação como fim de
>     sessão. Agora só a renovação que falha encerra a sessão no web;
>   - o limite de login por e-mail (Fase 2) contava a falha depois do bcrypt, e uma rajada
>     simultânea passava inteira. Agora a tentativa é reservada antes, de forma atômica
>     (`LoginAttemptsService.consume`);
>   - redefinir a senha ou usar o "Não fui eu" não liberava o bloqueio de tentativas, embora a
>     mensagem mandasse a pessoa para lá. Agora libera;
>   - os eventos `login` e `login_failed` guardavam IP e navegador sem prazo. Agora saem depois de
>     30 dias, como as sessões (índice novo por tipo e data);
>   - "Desconectar" (Fase 5) aceitava sessão já vencida, e duas desconexões seguidas podiam trazer
>     de volta à lista o aparelho desconectado.
>
> Ajustes da Fase 1 em relação ao texto abaixo:
>
> - **1.1:** a sessão conta como encerrada pela data de `revokedAt` ou de `expiresAt` (esta nunca
>   passa do prazo absoluto). A migration `20261130120000_user_sessions_retention_indexes`
>   cria índices nas duas colunas.
> - **1.3:** o evento `login_failed` foi para a **Fase 2.2**. A trilha é append-only e sem expurgo:
>   sem o limite por conta da 2.2, um atacante conseguiria enchê-la de propósito com tentativas
>   falhas. `login` e `session_reuse_detected` entraram.
> - **1.4:** a checagem roda no construtor do `SessionService`, ou seja, na subida da API. Os
>   valores de `JWT_SECRET` e `JWT_REFRESH_SECRET` no Railway foram conferidos em 2026-11-30 (32+
>   caracteres e diferentes). Se algum mudar e não passar, o deploy novo não sobe (a versão
>   anterior continua no ar).
>
> Ajustes da Fase 2:
>
> - **2.1:** só avisar o e-mail antigo não bastava. Depois da troca, o "Esqueci minha senha" manda o
>   link para o endereço novo, e o antigo não aponta mais para conta nenhuma: quem perdeu a conta
>   ficava sem saída. O aviso agora traz o link **"Não fui eu"** (decidido em 30/11/2026), descrito
>   na 2.1.
> - **2.2:** o limite conta em memória quando o Redis falha ou não está configurado, como o rate
>   limit. O `login_failed` guarda o número da tentativa e é gravado sem esperar, para o tempo da
>   resposta não diferenciar conta existente de inexistente.
>
> Ajustes da Fase 3:
>
> - Os prazos não ficam gravados na sessão: saem da coluna `persistent` (`SESSION_LIFETIMES` em
>   `session.service.ts`). A migration `20261201130000_user_sessions_persistent` cria a coluna com
>   padrão `true`, e as sessões existentes continuam como estavam.
> - Sem "Manter conectado", o cookie do access token também é de sessão, e não só o do refresh:
>   reabrir o navegador nos 15 minutos do access token não devolve a conta. O refresh token assinado
>   vence junto com a inatividade do tipo (2 h ou 7 dias).
> - O evento `login` na trilha guarda `manterConectado`.
>
> Ajustes da Fase 4:
>
> - Antes de trocar para `SameSite=Lax`, conferido que o site em produção chama
>   `https://api.zeloo.app.br` (mesmo site) e que o retorno do GitHub no `/ops` é uma navegação
>   GET de nível superior, em que o `Lax` envia o cookie do `state`.
> - Ao gravar o `csrf_token` com o domínio pai, a API apaga na mesma resposta o cookie antigo, preso
>   ao host da API. Com os dois, a API leria um e o site ecoaria o outro.
> - A checagem por origem continua como reserva quando falta o token: nada quebra se a variável não
>   estiver definida.
> - Teste de ponta a ponta local, com a API da branch e o site em `app.zeloo.test` /
>   `api.zeloo.test` (mesmo site, como em produção), no lugar do preview: um preview da Vercel é
>   outro site e não recebe cookies `Lax` da API.

## Contexto

Uma análise da sessão do usuário concluiu que o núcleo está bem resolvido e que os problemas estão
em volta dele.

**O que já existe e fica como está:**

- Tokens em cookies `httpOnly`; nada de sessão no `localStorage`.
- Cada login é uma linha em `user_sessions`, conferida **em toda requisição**: revogar derruba o
  acesso na hora, sem esperar o access token vencer ([session.service.ts](../../apps/api/src/auth/session.service.ts)).
- Access token de 15 min; refresh token de uso único, trocado a cada renovação, com detecção de
  reuso (o reuso fora da janela de 60 s revoga a sessão inteira).
- Expiração de **7 dias de inatividade** (deslizante) e **30 dias no máximo** (absoluta).
- Troca e redefinição de senha encerram as outras sessões na mesma transação da senha nova.
- Ações sensíveis pedem a senha de novo: trocar senha, e-mail e telefone, e desvincular o WhatsApp.
- CSRF por origem permitida, inclusive no login (bloqueia "login CSRF"); previews da Vercel
  proibidos contra a API de produção.

**Lacunas encontradas** (numeradas como na análise):

| #   | Lacuna                                                                                             | Fase |
| --- | -------------------------------------------------------------------------------------------------- | ---- |
| 1   | `user_sessions` nunca é limpa: guarda IP e navegador para sempre (dado pessoal, fora da retenção). | 1    |
| 2   | Trocar o e-mail não avisa o endereço antigo nem confirma o novo.                                   | 2    |
| 3   | `SameSite=None` em produção, necessário só por causa da origem antiga `*.vercel.app`.              | 4    |
| 4   | O token CSRF por cookie não funciona em produção (cookie preso a `api.zeloo.app.br`).              | 4    |
| 5   | Sessão que acaba com o app aberto não leva ao login: a tela fica mostrando erros.                  | 1    |
| 6   | Login limitado só por IP; e-mail inexistente responde mais rápido (revela se a conta existe).      | 2    |
| 7   | Login, login falho e reuso de refresh token não viram evento de segurança.                         | 1    |
| 8   | Segredos JWT sem validação de tamanho nem de diferença na subida da API.                           | 1    |
| 9   | Expiração única de 7/30 dias, inclusive em computador compartilhado (ver a seção abaixo).          | 3    |

---

## A expiração de 7 e 30 dias

**É prática comum para apps de consumo e não é, por si só, um risco alto aqui.** Google, GitHub,
redes sociais e a maioria dos apps de controle financeiro pessoal mantêm a pessoa logada por
semanas. Bancos e corretoras derrubam em minutos porque uma sessão roubada ali **move dinheiro**.
A OWASP (Session Management Cheat Sheet) recomenda calibrar pelo valor do que a sessão protege:
de 2 a 5 minutos de inatividade para aplicações de alto valor e de 15 a 30 para baixo risco,
com "lembrar de mim" como exceção explícita, escolhida pela pessoa.

**O que uma sessão roubada consegue fazer no Zeloo:**

- **Não move dinheiro**: o app registra lançamentos, não faz Pix nem pagamento.
- **Lê** todo o histórico financeiro da pessoa (dado sensível) e **altera ou apaga** lançamentos.
- **Não troca** senha, e-mail nem telefone, nem desvincula o WhatsApp: tudo isso pede a senha atual.
- Não sobrevive à revogação: "sair de todos", trocar a senha ou redefinir pelo e-mail derruba o
  ladrão na hora.

**Onde está o risco real:** o cookie de refresh é **persistente** (`maxAge` de 7 dias). Fechar o
navegador **não** desloga. Num computador compartilhado (trabalho, lan house, casa de parente), a
próxima pessoa abre o Zeloo e entra na conta, mesmo dias depois. Esse é o cenário que o 7/30 dias
deixa aberto, não um ataque sofisticado.

**Proposta (Fase 3):** manter 7/30 dias, mas como **escolha da pessoa** ("Manter conectado" no
login), e não como padrão silencioso para todos. É o modelo da maioria dos serviços.

---

## Fase 1 — Ganhos rápidos (1 PR)

### 1.1 Retenção de `user_sessions`

- **API:** `SessionService.purgeExpired()` apaga sessões com `revokedAt` ou `absoluteExpiresAt`
  (ou `expiresAt`) mais antigos que **30 dias**. Os 30 dias de folga mantêm o rastro de uma sessão
  revogada por reuso, para investigar.
- Job diário em `auth/session-retention.service.ts`, no mesmo molde de
  [password-reset-retention.service.ts](../../apps/api/src/auth/password-reset-retention.service.ts)
  (idempotente; várias réplicas não atrapalham).
- **Índice:** `@@index([expiresAt])` para o `deleteMany` não varrer a tabela.
- **Docs:** acrescentar `user_sessions` à tabela de [retenção](../011-retencao-e-backups.md).
- **Teste:** integração com sessões ativa, vencida há 10 dias, vencida há 40 dias e revogada há
  40 dias: só as duas últimas somem.

### 1.2 Sessão encerrada com o app aberto → login

- **Web:** em [api-client.ts](../../apps/web/src/lib/api-client.ts), quando o 401 continua
  depois da tentativa de renovação (e a rota não é de auth), disparar um evento
  `zeloo-session-expired`, uma vez só.
- O `AuthProvider` escuta o evento, limpa o estado (`setUser(null)` e `clearTransactionsCache()`)
  e leva a `/login?sessao=expirada`.
- A tela de login mostra "Sua sessão terminou. Entre de novo para continuar."
- Fora do `/app` (páginas públicas), o evento não redireciona.
- **Teste:** Puppeteer com a API simulada respondendo 401 em `/auth/refresh` durante o uso.

### 1.3 Eventos de segurança

- Registrar em `UserSecurityEvent`:
  - `login` (IP, navegador);
  - ~~`login_failed`~~ (movido para a 2.2, ver o status no topo);
  - `session_reuse_detected` (no ramo de reuso de `SessionService.refresh`).
- Atualizar o comentário de tipos em `schema.prisma`.
- **Teste:** unitário do `SessionService` para o reuso; integração do login.

### 1.4 Validação dos segredos na subida

- Na inicialização da API: `JWT_SECRET` e `JWT_REFRESH_SECRET` com **32+ caracteres** e
  **diferentes entre si**. A `OPS_JWT_SECRET` já é conferida. Falha impede a subida, com uma
  mensagem clara.
- Conferir antes que os valores do Railway passam na regra, para o deploy não cair.

## Fase 2 — Proteção da conta (1 PR)

### 2.1 Troca de e-mail

- **Aviso ao endereço antigo**, no mesmo molde do aviso de troca de senha
  (`PasswordChangeNotifier`): "o e-mail da sua conta mudou para j\*\*\*@…; se não foi você,
  redefina a senha".
- **Sem confirmação do endereço novo** (decidido em 30/11/2026): a troca continua valendo na hora,
  como hoje.
- **Link "Não fui eu"** no aviso (decidido em 30/11/2026), de uso único e válido por 7 dias
  (`email_change_revert_tokens`, só o hash). A tela `/recuperar-conta` pede uma senha nova; ao
  salvar, a conta volta ao e-mail antigo, todas as sessões caem e os links "Não fui eu" da conta
  somem, inclusive os que foram para o endereço de quem trocou. Uma segunda troca não invalida o
  link da primeira.
- **Reserva do e-mail antigo:** enquanto o link vale, o endereço antigo não pode ser cadastrado nem
  posto em outra conta. Sem isso, o invasor ocuparia o endereço e o link não teria para onde
  devolver a conta.
- **Teste:** unitário do aviso (destino = e-mail antigo, novo mascarado); integração da troca e do
  "Não fui eu" (duas trocas do invasor, link usado, link vencido).

### 2.2 Login: limite por conta e tempo constante

- Limite por e-mail no Redis: depois de **5 falhas em 15 min**, a conta responde
  "muitas tentativas, tente em X min", com o mesmo texto exista a conta ou não. Some no login certo
  ou no fim da janela.
- Com o Redis fora do ar, o limite por IP que já existe continua valendo (mesma política do
  `ResilientThrottlerStorage`).
- **Tempo constante:** com e-mail inexistente, rodar `bcrypt.compare` contra um hash fixo, para a
  resposta levar o mesmo tempo.
- **Evento `login_failed`** (veio da 1.3): só quando o e-mail existe e só enquanto a conta não
  estiver bloqueada pelo limite acima, o que deixa no máximo 5 eventos a cada 15 min por conta.
- **Teste:** unitário do limitador; integração de 6 tentativas.

### 2.3 Aviso de novo acesso _(opcional)_

- E-mail "novo acesso à sua conta" quando o login vem de um navegador (user-agent resumido) que
  não aparece nas sessões dos últimos 30 dias. Depende de 1.1 (para saber o que é recente) e de
  1.3.

## Fase 3 — "Manter conectado" (1 PR)

| Login                                  | Cookie de refresh                                    | Inatividade | Máximo  |
| -------------------------------------- | ---------------------------------------------------- | ----------- | ------- |
| **Sem** "Manter conectado"             | de sessão (sem `maxAge`): some ao fechar o navegador | 2 h         | 12 h    |
| **Com** "Manter conectado" (como hoje) | persistente                                          | 7 dias      | 30 dias |

- **API:** `LoginDto.remember?: boolean`; a `UserSession` guarda `persistent` e os prazos dela.
  `refresh` respeita os prazos da sessão, e o cookie sai com ou sem `maxAge` conforme o tipo.
- **Web:** checkbox "Manter conectado" no login, **desmarcado por padrão**.
- **Migração:** as sessões existentes viram `persistent = true` (ninguém é deslogado no deploy).
- **Decidido (30/11/2026):** 2 h de inatividade e 12 h no máximo sem "Manter conectado"; checkbox
  desmarcado por padrão.
- No celular, onde o navegador quase nunca "fecha", a diferença é menor; o ganho é no computador.

## Fase 4 — Cookies e CSRF (a origem antiga já redireciona desde 30/11/2026)

1. **Desligar `https://financial-vellun-web.vercel.app`** da lista de
   [http-origin.util.ts](../../apps/api/src/common/http-origin.util.ts):
   - antes, conferir nos logs da API (`Origin` das requisições) se ainda há tráfego por ela;
   - na Vercel, redirecionar esse domínio para `https://zeloo.app.br`;
   - atualizar os specs que citam o endereço (`csrf.guard.spec.ts`, `http-origin.util.spec.ts`);
     o agente de IA já não o usa.
   - Os cookies de sessão moram em `api.zeloo.app.br`, não no endereço do site: quem chegar pelo
     link antigo e for redirecionado **continua logado**.
2. **`SameSite=Lax`** nos cookies do produto e do `/ops`: `zeloo.app.br` e `api.zeloo.app.br` são o
   mesmo site, então os cookies continuam indo e passam a ser recusados em contexto de terceiros.
3. **CSRF por cookie funcionando de verdade:** gravar só o `csrf_token` com
   `Domain=.zeloo.app.br` (variável `CSRF_COOKIE_DOMAIN`; sem ela, comportamento atual), para o front
   ler e ecoar no cabeçalho. Os cookies de sessão continuam presos à API.
4. **Teste:** `csrf.guard.spec` e um teste de ponta a ponta no preview com o domínio real.

## Fase 5 — Produto

- **Sessões ativas na tela "Minha conta"** (feito): card "Aparelhos conectados" com navegador e
  sistema ("Chrome no Windows"), último uso aproximado e o tipo de login, "Desconectar" em cada um e
  "Sair de todos". O deste navegador vem primeiro, marcado, e sai por "Sair".
  - API: `GET /auth/sessions` (só o resumo do aparelho; IP e `User-Agent` bruto não saem) e
    `DELETE /auth/sessions/:id` (404 para sessão de outra conta ou já encerrada; evento
    `session_revoked` na trilha).
  - **Cidade pelo IP ficou de fora:** exige uma base de geolocalização (ex.: MaxMind GeoLite2, com
    conta e atualização periódica) ou um serviço externo que receberia o IP de cada pessoa. Para
    decidir depois, se a lista sem cidade não bastar.
  - O cliente HTTP do web passou a aceitar resposta 204 (sem corpo); antes, `res.json()` lançava
    e a ação que deu certo aparecia como erro.
- **WhatsApp e revogação:** "sair de todos" e redefinir a senha **não** desfazem o vínculo do
  número, e assim fica (decidido em 30/11/2026): o número já foi verificado, e desvinculá-lo é uma
  ação à parte, que pede a senha.
- **Segundo fator (TOTP)**, opcional para quem quiser: mais para frente.

## Decisões

Tomadas em 30/11/2026:

1. **Fase 2.1:** avisar o e-mail antigo, com o link "Não fui eu"; o novo não precisa de confirmação.
2. **Fase 3:** 2 h de inatividade e 12 h no máximo sem "Manter conectado"; checkbox desmarcado.
3. **Fase 5:** redefinir a senha **não** desvincula o WhatsApp.
4. **Fase 4:** o endereço `financial-vellun-web.vercel.app` foi desligado. Desde 30/11/2026 a Vercel
   o redireciona (307) para `zeloo.app.br`, mantendo caminho e parâmetros. Falta só a parte do
   código: tirá-lo da lista de origens da API e passar os cookies para `SameSite=Lax`.

## Como verificar

- Fases 1 e 2: suíte da API com integração (`_validation`), mais Puppeteer para o 1.2.
- Fase 3: login com e sem "Manter conectado", fechar e reabrir o navegador (o cookie de sessão
  some), e esperar a inatividade com o relógio da sessão adiantado no banco de teste.
- Fase 4: no preview, mutação vinda de outra origem é recusada; o fluxo normal (lançar, pagar,
  sair) funciona; o `csrf_token` aparece em `document.cookie` em `zeloo.app.br`.
