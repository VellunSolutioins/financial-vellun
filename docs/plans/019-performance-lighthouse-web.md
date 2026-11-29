# Plano: performance do web no Lighthouse (dashboard e home)

Data: 28/11/2026. **Base: branch `feat/visualLab`** (commit `ec386ff`).
Escopo: `apps/web`, mais dois ajustes pequenos na API (CORS).

> ## Status (28/11/2026): Fases 1 e 2 implementadas na `feat/visualLab` (sem commit)
>
> Medido do mesmo jeito da linha de base (build de produção isolado, Lighthouse CLI mobile,
> mediana de 3 execuções; dashboard com a API simulada):
>
> | Página    | Antes | Depois | O que mudou nas métricas                              |
> | --------- | ----- | ------ | ----------------------------------------------------- |
> | Dashboard | 70    | 82     | LCP 6,9 → 4,9 s · CLS 0,128 → 0,001 · TBT 150 → 60 ms |
> | Login     | 86    | 93     | LCP 4,1 → 3,2 s · 486 → 325 KiB                       |
> | Home      | 41    | 63     | LCP 8,1 → 3,2 s · SI 4,8 → 1,7 s · TBT 7,8 → 3,5 s    |
>
> Decisões e ajustes da implementação, que corrigem o texto abaixo:
>
> - **1.2:** os gráficos saíram para `IncomeExpenseBars`, `CashFlowChart` e `CategoryDonutPie`,
>   carregados por `components/dashboard/lazy-charts.tsx` com um bloco da mesma altura enquanto
>   chegam (sem CLS). O tipo `CategoryShare` foi para `category-share.ts`, para quem só usa o tipo
>   (`FixedSummary`) não puxar o `recharts`.
> - **1.5:** além de reservar a largura, o `Amount` sem `animate` deixou de rodar a animação por
>   baixo (antes, todo valor da tela fazia ~40 re-renders na carga).
> - **1.6:** o middleware ficou, com `matcher: ['/app/:path*']`, já que o comentário dele o mantém
>   como ponto de extensão.
> - **CLS novo na home (0,25), corrigido:** com a página hidratando mais cedo, apareceu um
>   deslocamento que antes ficava escondido. A linha "controle financeiro pelo whatsapp · hh:mm em
>   brasília" cabia numa linha com a fonte reserva e quebrava quando a JetBrains Mono carregava. No
>   celular a hora agora fica sempre na segunda linha (`hero.tsx`).
> - **2.1:** `scene-gate.ts` (`whenSceneWanted`) adia cada cena até `load` + ocioso + perto da
>   tela. A carteira usa meia tela de antecedência. As seções com scroll só criam a cena quando
>   já entraram 10% na tela (com antecedência, nasciam junto com a página, porque começam logo
>   abaixo do hero).
> - **2.3:** o pôster (`public/marca/hero-moeda.webp`, 29 KB, com transparência) é o quadro
>   `POSTER_FRAME` capturado do próprio canvas. Ele vale para movimento reduzido (que antes rodava
>   o 3D congelado), economia de dados, `deviceMemory <= 2` e falta de WebGL. O corte de
>   "aparelho fraco" ficou em 2 GB, e não 4 como no plano: 4 GB pegaria boa parte dos Android
>   intermediários.
> - **2.4:** sem mapa de ambiente pré-gerado. A medição mostrou que o custo do `PMREMGenerator`
>   (~850 ms com CPU 4×, GPU real) é **compilação de shader**: um segundo `fromScene` no mesmo
>   renderer leva 15 ms, e o tamanho do mapa (256/128/64) não muda nada. Como cada cena tem
>   seu próprio contexto WebGL, essa compilação se repete por cena.
> - **Pendente — 2.5 (renderer compartilhado):** é o que resta para o TBT da home (~3,5 s no
>   Lighthouse, quase todo da criação da carteira logo após o `load`). Um renderer e um mapa de
>   ambiente para as três cenas eliminaria duas das três compilações, inclusive as que agora
>   acontecem quando o usuário rola até o chat e o fluxo do dinheiro. Antes de decidir, conferir
>   num celular real se há travada perceptível nesse momento.

## Contexto

O Lighthouse do Chrome (mobile), rodado no dashboard pessoal (`/app/pessoal/dashboard`), deu
**29 de performance**: LCP 32,4 s, Speed Index 42,2 s, TBT 4.080 ms e CLS 0,125.

A análise reproduziu essa medição e separou duas coisas:

1. **A maior parte da nota vem de medir o `next dev`**, e não o app como ele vai para produção.
2. **Mesmo em build de produção há problemas reais**: a home cai para 41 por causa das cenas
   3D, e o dashboard perde pontos por LCP alto, CLS e cerca de 280 KB (gzip) de JS que ele não usa
   na primeira tela.

---

## Como foi medido

- **Build de produção isolado:** cópia do commit (`git archive`) no scratchpad, `next build` e
  `next start` na porta 3100. O `.next` e o `pnpm dev` do repositório não foram tocados.
- **Lighthouse 12.8 por linha de comando**, perfil mobile padrão (4G lento simulado e CPU 4×),
  Chrome headless.
- **Dashboard com a API simulada** (Puppeteer intercepta `localhost:3001` e responde com dados
  fictícios e 300 ms de atraso, que é a latência média de `/dashboard/summary` no `/metrics` da
  API local). Os dados não são reais; o formato é o de `DashboardSummary`.
- **CLS:** `PerformanceObserver` de `layout-shift` num viewport de 412 px, registrando o elemento
  que se moveu.

### Resultados

| Página                  | Modo     | Nota   | FCP   | LCP    | TBT      | CLS   | SI    |
| ----------------------- | -------- | ------ | ----- | ------ | -------- | ----- | ----- |
| Dashboard (seu print)   | dev      | 29     | 2,2 s | 32,4 s | 4.080 ms | 0,125 | 42 s  |
| Dashboard (reproduzido) | dev      | 26     | 1,4 s | 39,0 s | 4.080 ms | 0,346 | 3,9 s |
| **Dashboard**           | **prod** | **70** | 1,1 s | 6,9 s  | 150 ms   | 0,128 | 1,7 s |
| Login                   | dev      | 45     | 1,4 s | 21,4 s | 3.520 ms | 0     | 1,5 s |
| **Login**               | **prod** | **86** | 1,1 s | 4,1 s  | 110 ms   | 0     | 1,1 s |
| Home (`/`)              | dev      | 35     | 1,9 s | 18,6 s | 9.100 ms | 0     | 8,7 s |
| **Home (`/`)**          | **prod** | **41** | 1,7 s | 8,1 s  | 7.820 ms | 0     | 4,8 s |

> O Lighthouse headless renderiza WebGL por software (SwiftShader), então o TBT da home fica
> exagerado em relação a um aparelho com GPU. A ordem de grandeza e as causas continuam as mesmas:
> num celular de entrada, a compilação de shaders também trava a thread principal.

---

## Diagnóstico

### D1. A medição foi feita no `next dev`

O processo na porta 3000 é `next dev`. Em desenvolvimento:

- o JS não é minificado: só o `main-app.js` tem **7,7 MB** sem compressão, e a página do dashboard
  mais 1,6 MB;
- tudo vem com `Cache-Control: no-store`, e a primeira visita a cada rota ainda espera a compilação;
- o React roda em modo de desenvolvimento, com checagens extras que aumentam o TBT.

Sob o 4G simulado do Lighthouse, baixar vários MB explica sozinho o LCP de 32 s e o SI de 42 s. Em
produção, o mesmo dashboard carrega **~260 KB gzip de JS** e fica com nota 70.

O aviso "There may be stored data affecting loading performance: IndexedDB" vem do perfil do
navegador (extensões e dados salvos de `localhost`), não do app.

### D2. Toda rota baixa o three.js e a cena da carteira (home)

Em produção, **dashboard e login baixam ~160 KB gzip que não usam**: three.js (`deef2437`, 82 KB),
o chunk `61b75d4c` (63 KB), a cena da carteira (`9300`, 9 KB), `1353` (5 KB) e
`/marca/zeloo-simbolo.svg`.

Por que isso acontece:

1. O HTML de qualquer rota inclui os chunks `app/page-*.js` (home) e `app/(auth)/layout-*.js`. O
   `client-reference-manifest` do dashboard aponta módulos das páginas públicas para esses chunks,
   e o `not-found.tsx` da raiz (renderizado como limite de 404 em toda rota) usa
   `SiteHeader`/`SiteFooter` das páginas públicas.
2. O chunk `app/page-*.js` termina executando a entrada da home (`e(e.s=…)`), o que avalia
   `hero-wallet/index.tsx`.
3. Esse módulo tem um efeito colateral no topo:
   [hero-wallet/index.tsx:23](../../apps/web/src/components/marketing/hero-wallet/index.tsx#L23)
   `if (typeof window !== 'undefined') void loadAssets();`, que importa `./scene` (three.js) e busca
   o SVG **assim que o módulo carrega**, em qualquer página.

### D3. O `recharts` entra na primeira carga do dashboard sem ser usado

[dashboard/page.tsx:3](../../apps/web/src/app/app/pessoal/dashboard/page.tsx#L3) importa
`recharts` de forma estática, mas os gráficos só aparecem na "análise completa"
([linha 574](../../apps/web/src/app/app/pessoal/dashboard/page.tsx#L574)), que começa **fechada**.
São **~115 KB gzip** (chunks `8142`, `5362` e `8941`), cerca de 45% do JS da rota. O Lighthouse
aponta 80 KB não usados só no `8142`. O mesmo padrão aparece no
[dashboard empresarial](../../apps/web/src/app/app/empresa/dashboard/page.tsx#L13) e em
[CategoryDonut.tsx](../../apps/web/src/components/transactions/CategoryDonut.tsx#L2).

### D4. Cascata de requisições antes do conteúdo (LCP do dashboard)

O elemento de LCP é a frase do resumo do mês (`<p class="max-w-2xl …">`), com **6,5 s de atraso de
renderização** e 0 s de download. Ela só aparece no fim de uma cadeia serial:

```
HTML → JS (≈840 KB no total) → hidratação
  → OPTIONS + GET /auth/me                       (AuthProvider)
  → layout libera os filhos
  → OPTIONS + GET /dashboard/summary              (1ª carga, sem período)
  → setSelectedMonth → OPTIONS + GET /dashboard/summary?period_start=…   (2ª carga)
```

Três problemas nessa cadeia:

- **Resumo buscado duas vezes.** O primeiro `GET /dashboard/summary` vai sem período, e a API usa o
  mês corrente como padrão
  ([dashboard.service.ts:87](../../apps/api/src/dashboard/dashboard.service.ts#L87)). Em seguida o
  efeito da [linha 254](../../apps/web/src/app/app/pessoal/dashboard/page.tsx#L254) pede o mesmo mês
  com o período explícito. Quando o último mês com movimento é o corrente (o caso comum), a segunda
  chamada é idêntica à primeira. O `/metrics` local confirma: 27 resumos para 32 cargas de
  `/financial-resources`.
- **Preflight CORS em toda chamada.** O
  [api-client.ts:78](../../apps/web/src/lib/api-client.ts#L78) manda `Content-Type:
application/json` também no GET, e isso transforma cada GET numa requisição "não simples". Como o
  `enableCors` da API ([main.ts:61](../../apps/api/src/main.ts#L61)) não define `maxAge`, o Chrome
  guarda o preflight por só 5 s. Resultado: um `OPTIONS` antes de cada chamada, ou seja, uma ida e
  volta a mais em cada passo da cadeia. Em produção, web e API estão em domínios diferentes
  (`zeloo.app.br` × `api.zeloo.app.br`), então isso vale lá também.
- **Dados só depois da autenticação.** O dashboard só monta depois que `/auth/me` responde
  ([app/layout.tsx:177](../../apps/web/src/app/app/layout.tsx#L177)), então o resumo nunca começa
  em paralelo com a sessão.

### D5. CLS do dashboard: a contagem animada do saldo

Medido em 412 px: três deslocamentos (0,085 + 0,130 + 0,126) entre 0,9 s e 1,0 s, todos com a
mesma causa. O `Amount animate` do card de saldo
([dashboard/page.tsx:443](../../apps/web/src/app/app/pessoal/dashboard/page.tsx#L443)) sobe de
R$ 0 até o valor final. A largura do número muda a cada quadro, e a linha
"+ R$ … investidos" (no mesmo `flex-wrap`) quebra e volta, empurrando a seção "Resumo do mês" 20 px
para baixo e para cima.

Contribuições menores: o bloco de categorias muda de altura (253 → 233 px) quando os recursos
chegam, e os textos "Carregando..." do layout e da página são trocados pelo conteúdo sem espaço
reservado.

### D6. Home: as três cenas 3D travam a thread principal

Em produção: TBT de 7,8 s, com tarefas longas de 3,7 s, 2,2 s (cena da carteira) e 1,3 s (cena do
chat). O LCP é o `<h1>` do hero, que já vem do servidor. Ele marca 8,1 s porque a nova pintura do
texto (troca da fonte) fica presa atrás dessas tarefas.

- **As três cenas são criadas logo na montagem.** A carteira (já na carga do módulo, ver D2), o
  chat ([chat-flow/index.tsx:139](../../apps/web/src/components/marketing/chat-flow/index.tsx#L139))
  e o fluxo do dinheiro
  ([money-flow/index.tsx:118](../../apps/web/src/components/marketing/money-flow/index.tsx#L118))
  importam a cena e criam o renderer na hora. O `IntersectionObserver` só controla o _loop_ de
  animação, não a criação. O fluxo do dinheiro fica várias telas abaixo, numa trilha de `420vh`.
- **Cada cena repete o trabalho caro:** um `WebGLRenderer` próprio (três contextos WebGL), com
  `antialias: true` e `pixelRatio` até 2. Cada uma também gera um `PMREMGenerator` +
  `RoomEnvironment` em tempo de execução, e o fluxo do dinheiro ainda liga `VSMShadowMap`. A
  compilação de shaders é síncrona no primeiro `render`.
- No celular, a carteira fica **abaixo da dobra** (como diz o próprio comentário do componente), mas
  é criada mesmo assim.

### D7. Pontos menores

- [middleware.ts](../../apps/web/src/middleware.ts) é um no-op sem `matcher`: roda em toda
  requisição, inclusive em `/_next/static/*`. Custo pequeno, mas gratuito de remover.
- `JetBrains_Mono` é pré-carregada em todas as rotas. No app ela só aparece em rótulos pequenos.
- `/features/public` levou ~1 s em média localmente (2 chamadas). Vale olhar se isso se repetir em
  produção.

---

## Plano

Ordenado por ganho ÷ esforço. Cada fase fecha com um build de produção e uma nova medição (ver
[Como verificar](#como-verificar)).

### Fase 0 — Medir do jeito certo (sem código)

1. **Nunca medir no `pnpm dev`.** Para medir local: `pnpm --filter @financial-vellun/web build` e
   `next start` (com o dev parado, ver o cuidado com o `.next` abaixo), ou medir direto na URL de
   produção/preview do Railway.
2. Rodar o Lighthouse numa **janela anônima**, sem extensões, para sumir o aviso de IndexedDB.
3. Registrar a linha de base deste documento (dashboard 70, login 86, home 41) e comparar fase a
   fase.

> Rodar `next build` em `apps/web` com o `next dev` aberto sobrescreve o `.next` e quebra o CSS do
> dev. Parar o dev antes, ou buildar numa cópia como foi feito nesta análise.

### Fase 1 — Ganhos rápidos (1 PR, baixo risco)

| #   | Mudança                                                                                                                                                                                                                                                                       | Ataca | Ganho esperado                                      |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------- |
| 1.1 | **Tirar o `loadAssets()` do topo de `hero-wallet/index.tsx`.** A busca passa a começar dentro do `useEffect` (ou por um `<link rel="modulepreload">` só na home).                                                                                                             | D2    | −160 KB gzip e −1 contexto de trabalho em toda rota |
| 1.2 | **`recharts` sob demanda:** mover os gráficos da "análise completa" para um componente carregado com `next/dynamic(() => import(...), { ssr: false })`, montado só quando `showDetails` abre. Repetir no dashboard empresarial e no `CategoryDonut`.                          | D3    | −115 KB gzip na primeira carga do dashboard         |
| 1.3 | **Uma chamada de resumo só.** Só buscar de novo quando o mês escolhido for diferente do mês corrente (o padrão da API). Alternativa: a primeira chamada já define o período e o `selectedMonth` nasce do retorno.                                                             | D4    | −1 ida e volta (≈300 ms + preflight) no LCP         |
| 1.4 | **Sem preflight nos GETs:** no `api-client`, mandar `Content-Type` só quando houver corpo. Na API, `maxAge: 7200` no `enableCors` (vale para POST/PATCH com CSRF, que continuam com preflight).                                                                               | D4    | −1 ida e volta por chamada                          |
| 1.5 | **CLS do saldo:** reservar a largura final do número. Por exemplo, renderizar o valor final invisível (`invisible`) e sobrepor o animado na mesma célula de grid. Outra opção é tirar a animação do card de saldo. A linha "investidos" pode ir sempre para baixo no celular. | D5    | CLS de 0,128 para ~0                                |
| 1.6 | Remover o `middleware.ts` no-op (ou dar a ele um `matcher` que exclua `_next/static`, `_next/image` e arquivos estáticos).                                                                                                                                                    | D7    | Pequeno, em toda requisição                         |

Meta da fase: **dashboard ≥ 85** e **login ≥ 90** em build de produção.

### Fase 2 — Cenas 3D da home (1 PR)

| #   | Mudança                                                                                                                                                                                                                                                                                                                          | Ganho esperado                              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 2.1 | **Criar cada cena só perto da tela:** `IntersectionObserver` com `rootMargin` (ex.: `200px`) decide _quando importar e criar_ o stage, não só quando animar. Vale para chat, fluxo do dinheiro e a carteira no celular.                                                                                                          | Tira 2 das 3 inicializações da carga        |
| 2.2 | **Carteira no desktop depois do essencial:** criar o stage em `requestIdleCallback` (com `setTimeout` de reserva) depois do `load`, para o `<h1>` pintar antes.                                                                                                                                                                  | LCP do hero deixa de esperar o 3D           |
| 2.3 | **Pôster estático** (AVIF/WebP do quadro final, poucos KB) no lugar do canvas até a cena ficar pronta. Ele fica como versão definitiva com `prefers-reduced-motion`, `navigator.connection.saveData` ou aparelho fraco (`deviceMemory <= 4` / `hardwareConcurrency <= 4`).                                                       | Celular de entrada não paga o WebGL         |
| 2.4 | **Baratear cada cena:** `pixelRatio` máximo 1,5 no celular; `antialias: false` quando o DPR já é alto; sem `VSMShadowMap` no celular; um mapa de ambiente pré-gerado e compartilhado entre as cenas em vez de `PMREMGenerator` + `RoomEnvironment` em cada uma; `renderer.compileAsync(scene, camera)` antes do primeiro quadro. | Menos tarefas longas e menos memória de GPU |
| 2.5 | (Opcional) Um renderer compartilhado entre as cenas, para não manter três contextos WebGL. Só se 2.1–2.4 não bastarem: é a mudança mais invasiva.                                                                                                                                                                                | —                                           |

Meta da fase: **home ≥ 75** (TBT < 600 ms em build de produção). O visual não muda para quem rola
a página.

### Fase 3 — Estrutura (avaliar depois das fases 1 e 2)

Itens maiores, que só valem se as metas não forem atingidas:

1. **Rotas do app sem os chunks das páginas públicas.** Deixar o `not-found.tsx` raiz enxuto (sem
   `SiteHeader`/`SiteFooter` com componentes client) ou movê-lo para um grupo `(public)`, e
   conferir no HTML do dashboard que `app/page-*.js` e `app/(auth)/layout-*.js` sumiram. A 1.1 já
   remove o custo grande; esta tira o resto (~10 KB e a execução da entrada da home).
2. **Resumo em paralelo com a sessão.** Começar `GET /dashboard/summary` junto com `/auth/me` (por
   exemplo, num cache por módulo que o layout dispara e a página consome), em vez de esperar o
   layout liberar os filhos. Uma biblioteca de cache (TanStack Query ou SWR) resolve isso e também a
   deduplicação da 1.3, mas é dependência nova e merece uma ADR.
3. **Esqueleto com espaço reservado** no lugar dos "Carregando..." do layout e da página: mantém o
   CLS em zero quando o conteúdo chega e dá ao usuário uma primeira pintura com a forma da tela.
4. **Renderização no servidor do dashboard.** Exige que o servidor do Next leia a sessão (cookie no
   domínio `.zeloo.app.br`) e chame a API. É a mudança que mais reduz o LCP, mas mexe em
   autenticação e arquitetura. Fica para uma ADR própria, se ainda for necessária.

---

## Como verificar

Para cada PR:

1. Build de produção (`pnpm --filter @financial-vellun/web build` + `next start`, com o dev parado)
   ou deploy de preview.
2. Lighthouse mobile em janela anônima: `/`, `/login` e `/app/pessoal/dashboard`. Três execuções
   por página, usando a mediana.
3. Conferir na aba **Network** do dashboard e do login que não aparecem `three`, `zeloo-simbolo.svg`
   nem o chunk do `recharts` (até abrir "Ver análise completa").
4. Conferir que só há **um** `GET /dashboard/summary` e nenhum `OPTIONS` antes dos GETs.
5. CLS: no painel **Performance**, a faixa "Layout shifts" não deve mostrar a seção "Resumo do mês".
6. Visual: home e dashboard em 412 px, 768 px e 1280 px, nos temas claro e escuro, com e sem
   `prefers-reduced-motion`.

Para medir o dashboard sem login real, dá para repetir o roteiro desta análise: `puppeteer-core`
apontando para o Chrome local, `page.setRequestInterception(true)` respondendo às chamadas a
`localhost:3001` com JSON e cabeçalhos CORS, e o `startFlow` do Lighthouse navegando até a rota.
Tudo instalado fora do repositório.

## Resumo das metas

| Página    | Hoje (prod) | Depois da Fase 1 | Depois da Fase 2 |
| --------- | ----------- | ---------------- | ---------------- |
| Dashboard | 70          | ≥ 85             | ≥ 85             |
| Login     | 86          | ≥ 90             | ≥ 90             |
| Home      | 41          | ~45              | ≥ 75             |
