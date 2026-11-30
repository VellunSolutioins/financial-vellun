/**
 * Quando e como montar as cenas 3D das páginas públicas (plano 019, Fase 2).
 *
 * Criar uma cena é caro: baixar o three.js, gerar o mapa de ambiente e
 * compilar shaders trava a thread principal por centenas de milissegundos num
 * celular. Antes, as três cenas da home nasciam juntas na carga, inclusive as
 * que ficam várias telas abaixo. Agora cada uma espera a página terminar de
 * carregar e ficar ociosa e só então, perto da tela, é montada.
 */

/** Antecedência padrão: meia tela antes de a cena aparecer. */
const DEFAULT_ROOT_MARGIN = '50% 0px';

/**
 * Seções com scroll (chat, fluxo do dinheiro): só quando a seção já entrou
 * 10% na tela. Elas começam logo abaixo do hero, então qualquer antecedência
 * as criaria junto com a página; o canvas delas entra com fade, e no celular a
 * primeira etapa é só texto.
 */
export const SCROLL_SECTION_ROOT_MARGIN = '0px 0px -10% 0px';

/**
 * Chama `start` uma vez, quando a página já carregou, o navegador está ocioso
 * e `el` está a até `rootMargin` da área visível. Devolve o cancelamento.
 */
export function whenSceneWanted(
  el: Element,
  start: () => void,
  rootMargin = DEFAULT_ROOT_MARGIN,
): () => void {
  let cancelled = false;
  let observer: IntersectionObserver | undefined;
  let idleId: number | undefined;
  let timer: number | undefined;

  const watch = () => {
    if (cancelled) return;
    observer = new IntersectionObserver(
      (entries) => {
        if (cancelled || !entries.some((e) => e.isIntersecting)) return;
        observer?.disconnect();
        start();
      },
      { rootMargin },
    );
    observer.observe(el);
  };

  const afterLoad = () => {
    if (cancelled) return;
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(watch, { timeout: 2000 });
    } else {
      // Safari: sem `requestIdleCallback`, um respiro curto depois do load.
      timer = window.setTimeout(watch, 200);
    }
  };

  if (document.readyState === 'complete') afterLoad();
  else window.addEventListener('load', afterLoad, { once: true });

  return () => {
    cancelled = true;
    window.removeEventListener('load', afterLoad);
    if (idleId !== undefined) window.cancelIdleCallback(idleId);
    if (timer !== undefined) window.clearTimeout(timer);
    observer?.disconnect();
  };
}

/** Texto de um arquivo estático; resposta de erro (404, 500) vira falha, não um SVG vazio. */
export async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.text();
}

interface NetworkInformationLike {
  saveData?: boolean;
}

/**
 * Sem cena 3D: quem pediu economia de dados ou tem um aparelho muito fraco
 * (até 2 GB de memória, quando o navegador informa). Esses ficam com a versão
 * parada (o pôster no hero, só o texto nas seções com scroll).
 */
export function prefersLiteScenes(): boolean {
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    deviceMemory?: number;
  };
  if (nav.connection?.saveData) return true;
  return nav.deviceMemory !== undefined && nav.deviceMemory <= 2;
}

/**
 * Layout de desktop (`lg` do Tailwind, 1024 px). Pela media query, como o CSS
 * — e não pela largura do canvas: com barra de rolagem (Windows), o canvas tem
 * ~17 px a menos que a janela, e entre 1024 e ~1040 px a cena escolhia o
 * layout de celular enquanto o texto já estava no de desktop.
 */
export function isWideLayout(): boolean {
  return window.matchMedia('(min-width: 1024px)').matches;
}

/** Tela de toque (celular/tablet): onde a GPU costuma ser mais modesta. */
function isTouchScreen() {
  return window.matchMedia('(pointer: coarse)').matches;
}

/**
 * Densidade de pixels do canvas: até 2 no desktop e 1,5 nas telas de toque.
 * Num celular com DPR 3, cada quadro desenhava 4× mais pixels do que com 1,5,
 * sem diferença visível numa cena em movimento.
 */
export function scenePixelRatio(): number {
  return Math.min(window.devicePixelRatio || 1, isTouchScreen() ? 1.5 : 2);
}

/** Antialias só onde ele aparece: com densidade 2, a própria tela já suaviza as bordas. */
export function sceneAntialias(): boolean {
  return scenePixelRatio() < 2;
}

/** Mapa de sombra: metade da resolução nas telas de toque (¼ dos pixels). */
export function sceneShadowMapSize(): number {
  return isTouchScreen() ? 1024 : 2048;
}
