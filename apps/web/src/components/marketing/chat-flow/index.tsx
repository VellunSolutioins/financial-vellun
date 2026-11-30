'use client';
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import {
  StoryGlows,
  StoryText,
  paintStory,
  useStoryRefs,
  type StoryChapter,
} from '../scroll-story';
import {
  SCROLL_SECTION_ROOT_MARGIN,
  fetchText,
  isWideLayout,
  prefersLiteScenes,
  whenSceneWanted,
} from '../scene-gate';
import { container } from '../styles';
import { CHAPTER_SPANS, chapterOpacity } from './timeline';

/**
 * Seção "Como funciona": a conversa com o Zeloo acontece no celular conforme
 * o scroll (ver `timeline.ts`), e o texto de apoio troca a cada etapa (ver
 * `scroll-story.tsx`). A cena é three.js e só carrega no navegador.
 */

const CHAPTERS: StoryChapter[] = [
  { step: 'mensagem', lead: 'Conte ao Zeloo qual foi o pagamento.' },
  {
    step: 'áudio',
    lead: 'Menos digitação!',
    rest: 'Tá na correria? O Zeloo entende seus áudios contando sobre novos gastos.',
  },
  {
    step: 'comprovante',
    lead: 'Acabou de passar o cartão?',
    rest: 'Encaminhe o comprovante para o Zeloo e deixe o resto com ele ;)',
  },
  { step: 'em tempo real', lead: 'Controle em tempo real do seu dinheiro, feito por você!' },
];

/**
 * Celular: em cada etapa, primeiro só o texto e depois só o celular, com a
 * conversa daquela etapa tocando enquanto ele está na tela. As trocas são em
 * fade cruzado curto (o texto some enquanto o celular aparece, e o celular
 * some antes do texto da etapa seguinte entrar). A cena recebe um `p`
 * remapeado: a etapa dela começa quando o celular já está inteiro.
 */
const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
const SCENE_FROM = 0.38;
const SCENE_TO = 0.9;
function alternate(p: number) {
  const last = CHAPTER_SPANS.length - 1;
  let i = 0;
  while (i < last && p >= CHAPTER_SPANS[i + 1][0]) i++;
  const [a, bRaw] = CHAPTER_SPANS[i];
  const b = Math.min(1, bRaw);
  const local = (p - a) / (b - a);
  const textIn = i === 0 ? 1 : smooth(local / 0.08);
  // Na última etapa o celular não tem mais o que mostrar: fica só o texto, e
  // o scroll segue direto para a próxima seção.
  const textOut = i === last ? 1 : 1 - smooth((local - 0.2) / 0.12);
  const sceneIn = i === last ? 0 : smooth((local - 0.26) / 0.12);
  const sceneOut = 1 - smooth((local - SCENE_TO) / 0.1);
  const text = CHAPTER_SPANS.map((_, k) => (k === i ? textIn * textOut : 0));
  const sceneP =
    a + (b - a) * Math.min(1, Math.max(0, (local - SCENE_FROM) / (SCENE_TO - SCENE_FROM)));
  return { text, scene: sceneIn * sceneOut, sceneP };
}

/** Inércia do scroll: as mensagens chegam, não "pulam". */
const SPRING = 6; // 1/s

export function ChatFlow() {
  const sectionRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const story = useStoryRefs();

  useEffect(() => {
    const section = sectionRef.current;
    const canvasEl = canvasRef.current;
    if (!section || !canvasEl) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let target = 0;
    let p = 0;
    let time = 0;
    let frame = 0;
    let last = 0;
    let running = false;
    let stage: import('./scene').ChatStage | null = null;
    let disposed = false;

    const readScroll = () => {
      const r = section.getBoundingClientRect();
      // O ritmo é sempre o da trilha de 600vh (5 telas de scroll). No celular
      // a seção é mais curta (560vh): ela acaba logo depois de o texto da
      // última etapa aparecer, e o scroll segue para a próxima seção.
      const pace = window.innerHeight * 5;
      target = pace > 0 ? Math.min(1, Math.max(0, -r.top / pace)) : 0;
    };
    // No celular, texto e celular se alternam (ver `alternate`); no desktop,
    // o texto fica ao lado da cena o tempo todo.
    const mobile = () => !isWideLayout();
    const paint = () => {
      // A alternância só existe com a cena: sem ela (modo leve, sem WebGL,
      // falha ao carregar ou ainda carregando), o texto de cada etapa fica
      // inteiro, em vez de sumir para dar lugar a um celular que não vem.
      if (mobile() && stage) {
        const a = alternate(p);
        paintStory(story, p, a.text, CHAPTER_SPANS);
        canvasEl.style.opacity = String(a.scene);
        canvasEl.style.transition = 'none';
        return a.sceneP;
      }
      paintStory(story, p, chapterOpacity(p), CHAPTER_SPANS);
      canvasEl.style.opacity = '';
      canvasEl.style.transition = '';
      return p;
    };
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      readScroll();
      p = reduced ? target : p + (target - p) * (1 - Math.exp(-dt * SPRING));
      if (!reduced) time += dt;
      const sceneP = paint();
      stage?.render(sceneP, time);
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      if (running) return;
      running = true;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      running = false;
      cancelAnimationFrame(frame);
    };
    const size = () => {
      const r = canvasEl.getBoundingClientRect();
      if (stage && r.width && r.height) stage.resize(r.width, r.height);
    };

    // A cena só nasce depois da carga e perto da tela (`whenSceneWanted`);
    // até lá, e para sempre no modo leve, a seção é só o texto.
    const load = async () => {
      const [{ createChatStage }, svg] = await Promise.all([
        import('./scene'),
        fetchText('/marca/zeloo-simbolo.svg'),
        // A tela do celular usa a fonte do site: espera ela carregar.
        document.fonts.ready,
      ]);
      if (disposed) return;
      let created: import('./scene').ChatStage;
      try {
        created = createChatStage(canvasEl, svg, getComputedStyle(document.body).fontFamily);
      } catch {
        return; // Sem WebGL: fica só o texto.
      }
      await created.warm();
      if (disposed) {
        created.dispose();
        return;
      }
      stage = created;
      canvasEl.dataset.ready = '';
      size();
      readScroll();
      p = target;
      stage.render(paint(), time);
    };
    const cancelLoad = prefersLiteScenes()
      ? () => {}
      : whenSceneWanted(
          section,
          () => void load().catch(() => undefined), // Falhou: fica só o texto.
          SCROLL_SECTION_ROOT_MARGIN,
        );

    const observer = new IntersectionObserver(([entry]) =>
      entry.isIntersecting ? start() : stop(),
    );
    observer.observe(section);
    const resizer = new ResizeObserver(size);
    resizer.observe(canvasEl);
    readScroll();
    p = target;
    paint();

    return () => {
      disposed = true;
      cancelLoad();
      stop();
      observer.disconnect();
      resizer.disconnect();
      stage?.dispose();
    };
  }, [story]);

  return (
    <section
      id="como-funciona"
      ref={sectionRef}
      aria-labelledby="como-funciona-titulo"
      // Trilha do scroll: seis telas para as quatro etapas da conversa (no
      // celular, um pouco menos: a última etapa é só texto).
      className="relative h-[560vh] bg-surface lg:h-[600vh]"
    >
      <div className="sticky top-16 h-[calc(100svh-4rem)] overflow-hidden">
        <StoryGlows refs={story} />
        <canvas
          ref={canvasRef}
          aria-hidden
          className="absolute inset-0 h-full w-full opacity-0 transition-opacity duration-500 data-[ready]:opacity-100"
        />
        <div className={cn(container, 'pointer-events-none relative h-full')}>
          <h2 id="como-funciona-titulo" className="sr-only">
            Como funciona: do WhatsApp ao lançamento
          </h2>
          <StoryText
            refs={story}
            chapters={CHAPTERS}
            number="01"
            label="como funciona"
            side="right"
            mobile="center"
          />
        </div>
      </div>
    </section>
  );
}
