import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { AnaisSpineFace } from './AnaisSpineFace';
import { AnaisCoverFace } from './AnaisCoverFace';
import { AnaisDetailDialog } from './AnaisDetailDialog';
import type { AnaisEdition, AnaisSpinePalette } from '../../types/domain';
import type { AnaisDisplayMeta } from '../../lib/anaisSpine';
import { ANAIS_COVER_ASPECT } from '../../lib/anaisCoverCrop';

export interface AnaisBookEntry {
  edition: AnaisEdition;
  meta: AnaisDisplayMeta;
  palette: AnaisSpinePalette;
}

interface AnaisBookShelfCarouselProps {
  entries: AnaisBookEntry[];
}

interface CaptionTransitionState {
  currentIndex: number;
  prevIndex: number | null;
  dir: 1 | -1;
  seq: number;
}

const LOOP_MIN_ITEMS = 7;

const B = (r: number): number =>
  Math.abs(r) >= 1 ? Math.sign(r) * 0.5 : (r + Math.sin(Math.PI * r) / Math.PI) / 2;

const smoothstep = (x: number): number => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

function wrapRelative(v: number, s: number, total: number): number {
  let r = (((v - s) % total) + total) % total;
  if (r >= total / 2) r -= total;
  return r;
}

/**
 * Carrossel 3D em estante inspirado na interação lombada→capa:
 * as edições inativas repousam exibindo a lombada dinâmica em Castoro Titling;
 * a edição central gira em 3D revelando a capa frontal com inclinação sutil ao ponteiro.
 */
export function AnaisBookShelfCarousel({ entries }: AnaisBookShelfCarouselProps) {
  const N = entries.length;
  const shouldLoop = N >= LOOP_MIN_ITEMS;
  const copies = shouldLoop ? 3 : 1;
  const totalSlots = N * copies;
  const startSlot = shouldLoop ? N : 0;

  const shelfRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const openBtnRef = useRef<HTMLButtonElement>(null);
  const bookRefs = useRef<(HTMLDivElement | null)[]>([]);
  const spineShadeRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const coverShadeRefs = useRef<(HTMLSpanElement | null)[]>([]);

  const stateRef = useRef({
    s: startSlot,
    T: startSlot,
    hover: -1,
    activeReal: 0,
    lifts: [] as number[],
    mx: 0,
    my: 0,
    hasPointer: false,
    tiltX: 0,
    tiltY: 0,
    dragging: false,
    dragMoved: false,
    dx0: 0,
    T0: startSlot,
    isOpen: false,
    lastTime: 0,
    rafId: null as number | null,
    H: 360,
    ws: 72,
    d: 248,
    gap: 16,
    W: 960,
  });

  const wheelTimerRef = useRef<number | null>(null);
  const capTimerRef = useRef<number | null>(null);
  const reduceMotionRef = useRef(false);

  const [detailOpen, setDetailOpen] = useState(false);
  const [caption, setCaption] = useState<CaptionTransitionState>({
    currentIndex: 0,
    prevIndex: null,
    dir: 1,
    seq: 0,
  });

  const slotEntries = useMemo(() => {
    const list: Array<AnaisBookEntry & { slotKey: string; v: number; realIdx: number; isClone: boolean }> = [];
    for (let c = 0; c < copies; c += 1) {
      entries.forEach((entry, realIdx) => {
        const v = c * N + realIdx;
        list.push({
          ...entry,
          slotKey: shouldLoop ? `${entry.edition.id}--c${c}` : entry.edition.id,
          v,
          realIdx,
          isClone: shouldLoop && c !== 1,
        });
      });
    }
    return list;
  }, [copies, entries, N, shouldLoop]);

  const applyActiveCaption = useCallback((nextRealIdx: number, dir: 1 | -1) => {
    setCaption((prev) => {
      if (prev.currentIndex === nextRealIdx) return prev;
      return {
        currentIndex: nextRealIdx,
        prevIndex: prev.currentIndex,
        dir,
        seq: prev.seq + 1,
      };
    });
    if (capTimerRef.current !== null) {
      window.clearTimeout(capTimerRef.current);
    }
    capTimerRef.current = window.setTimeout(() => {
      setCaption((prev) => (prev.prevIndex === null ? prev : { ...prev, prevIndex: null }));
    }, 520);
  }, []);

  const renderFrame = useCallback(
    (now: number) => {
      const st = stateRef.current;
      st.rafId = null;

      if (N === 0) return;
      const dt = st.lastTime ? Math.min(0.05, Math.max(0.001, (now - st.lastTime) / 1000)) : 0.016;
      st.lastTime = now;

      const reduced = reduceMotionRef.current;
      const followRate = reduced ? 1 : 1 - Math.exp(-dt * (st.dragging ? 18 : 6.2));
      st.s += (st.T - st.s) * followRate;
      if (Math.abs(st.T - st.s) < 0.0005) {
        st.s = st.T;
      }

      if (shouldLoop && (st.s > totalSlots * 4 || st.s < -totalSlots * 4)) {
        const shift = Math.round(st.s / totalSlots) * totalSlots;
        st.s -= shift;
        st.T -= shift;
      }

      const rawRounded = Math.round(st.s);
      const ai = shouldLoop
        ? ((rawRounded % N) + N) % N
        : Math.max(0, Math.min(N - 1, rawRounded));

      if (ai !== st.activeReal) {
        const dir: 1 | -1 = st.T - st.s < 0 ? -1 : 1;
        st.activeReal = ai;
        applyActiveCaption(ai, dir);
      }

      const shelf = shelfRef.current;
      let targetTiltX = 0;
      let targetTiltY = 0;
      if (!reduced && !st.isOpen && st.hasPointer && shelf) {
        const rect = shelf.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const coverHalf = st.d * 0.56;
        const onCover =
          Math.abs(st.mx - centerX) < coverHalf &&
          Math.abs(st.my - centerY) < st.H * 0.56 &&
          Math.abs(st.T - st.s) < 0.3;

        if (onCover) {
          targetTiltY = ((st.mx - centerX) / coverHalf) * 9;
          targetTiltX = (-(st.my - centerY) / (st.H / 2)) * 6;
        } else {
          targetTiltY = ((st.mx - centerX) / Math.max(320, rect.width)) * 5;
        }
      }

      const tiltRate = reduced ? 1 : 1 - Math.exp(-dt * 7.5);
      st.tiltX += (targetTiltX - st.tiltX) * tiltRate;
      st.tiltY += (targetTiltY - st.tiltY) * tiltRate;
      if (Math.abs(targetTiltX - st.tiltX) < 0.01) st.tiltX = targetTiltX;
      if (Math.abs(targetTiltY - st.tiltY) < 0.01) st.tiltY = targetTiltY;

      let stillMoving =
        st.dragging ||
        st.s !== st.T ||
        st.tiltX !== targetTiltX ||
        st.tiltY !== targetTiltY;

      const liftRate = reduced ? 1 : 1 - Math.exp(-dt * 12);

      for (let v = 0; v < totalSlots; v += 1) {
        const el = bookRefs.current[v];
        if (!el) continue;

        const r = shouldLoop ? wrapRelative(v, st.s, totalSlots) : v - st.s;
        const ar = Math.abs(r);
        const o = smoothstep(Math.max(0, 1 - ar));
        const targetLift = st.hover === v && ar > 0.5 && !st.isOpen ? 1 : 0;
        const prevLift = st.lifts[v] ?? 0;
        let nextLift = prevLift + (targetLift - prevLift) * liftRate;
        if (Math.abs(targetLift - nextLift) < 0.002) {
          nextLift = targetLift;
        } else {
          stillMoving = true;
        }
        st.lifts[v] = nextLift;

        const x = r * (st.ws + st.gap) + (st.d - st.ws + st.gap * 1.65) * B(r);
        if (Math.abs(x) > st.W / 2 + st.d * 1.6) {
          el.style.visibility = 'hidden';
          continue;
        }
        el.style.visibility = '';

        const rotY = -90 * o + st.tiltY * o;
        const rotX = st.tiltX * o;
        const rotZ = reduced ? 0 : -4.2 * o;
        const z = o * st.H * 0.19;
        const y = -o * st.H * 0.022 - nextLift * st.H * 0.048;

        el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, ${z.toFixed(2)}px) rotateZ(${rotZ.toFixed(2)}deg) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
        el.style.zIndex = String(Math.round(100 - ar * 4));
        el.dataset.active = ar < 0.5 ? 'true' : 'false';

        const spShade = spineShadeRefs.current[v];
        if (spShade) {
          spShade.style.opacity = (o * 0.52).toFixed(3);
        }
        const cvShade = coverShadeRefs.current[v];
        if (cvShade) {
          cvShade.style.opacity = ((1 - o) * 0.45).toFixed(3);
        }
      }

      const openBtn = openBtnRef.current;
      if (openBtn) {
        const settle = smoothstep(Math.max(0, 1 - Math.abs(st.T - st.s) * 2.8));
        const scale = st.isOpen ? 0 : settle;
        openBtn.style.transform = `translate3d(${(-st.d * 0.52).toFixed(1)}px, ${(st.H * 0.36).toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
        openBtn.style.pointerEvents = scale > 0.65 ? 'auto' : 'none';
      }

      if (stillMoving) {
        st.rafId = window.requestAnimationFrame(renderFrame);
      } else {
        st.lastTime = 0;
      }
    },
    [N, applyActiveCaption, shouldLoop, totalSlots],
  );

  const wake = useCallback(() => {
    const st = stateRef.current;
    if (st.rafId !== null) return;
    st.rafId = window.requestAnimationFrame(renderFrame);
  }, [renderFrame]);

  const measure = useCallback(() => {
    const shelf = shelfRef.current;
    const stage = stageRef.current;
    if (!shelf || !stage) return;

    const st = stateRef.current;
    const mobile = window.innerWidth <= 767;
    const H = mobile
      ? Math.max(220, Math.min(window.innerWidth * 0.54, 300))
      : Math.max(290, Math.min(window.innerHeight * 0.42, 410));
    const ws = Math.max(54, Math.round(H * 0.205));
    const d = Math.round(H * ANAIS_COVER_ASPECT);
    const gap = Math.max(10, Math.round(H * 0.044));

    st.H = H;
    st.ws = ws;
    st.d = d;
    st.gap = gap;
    st.W = shelf.clientWidth || window.innerWidth;

    shelf.style.setProperty('--anais-book-h', `${H}px`);
    shelf.style.setProperty('--anais-ws', `${ws}px`);
    shelf.style.setProperty('--anais-d', `${d}px`);
    wake();
  }, [wake]);

  // Reinicia índices suavemente se a lista filtrada/carregada mudar de tamanho.
  useEffect(() => {
    const st = stateRef.current;
    st.s = startSlot;
    st.T = startSlot;
    st.activeReal = 0;
    st.hover = -1;
    st.lifts = new Array(totalSlots).fill(0);
    setCaption({ currentIndex: 0, prevIndex: null, dir: 1, seq: 0 });
    measure();
  }, [measure, startSlot, totalSlots]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reduceMotionRef.current = mq.matches;
    const onMotion = () => {
      reduceMotionRef.current = mq.matches;
      wake();
    };
    mq.addEventListener('change', onMotion);

    const shelf = shelfRef.current;
    let observer: ResizeObserver | null = null;
    if (shelf && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(shelf);
    }
    window.addEventListener('resize', measure);

    const handleGlobalMove = (e: PointerEvent) => {
      const st = stateRef.current;
      st.mx = e.clientX;
      st.my = e.clientY;
      st.hasPointer = true;
      if (st.dragging) {
        const dx = e.clientX - st.dx0;
        if (Math.abs(dx) > 5) {
          st.dragMoved = true;
          shelfRef.current?.classList.add('is-dragging');
        }
        if (st.dragMoved) {
          let nextT = st.T0 - dx / (st.ws + st.gap);
          if (!shouldLoop) {
            if (nextT < 0) nextT *= 0.28;
            if (nextT > N - 1) nextT = N - 1 + (nextT - (N - 1)) * 0.28;
          }
          st.T = nextT;
        }
      }
      wake();
    };

    const handleGlobalUp = () => {
      const st = stateRef.current;
      if (!st.dragging) return;
      st.dragging = false;
      shelfRef.current?.classList.remove('is-dragging');
      const rounded = Math.round(st.T);
      st.T = shouldLoop ? rounded : Math.max(0, Math.min(N - 1, rounded));
      wake();
      window.setTimeout(() => {
        st.dragMoved = false;
      }, 0);
    };

    window.addEventListener('pointermove', handleGlobalMove, { passive: true });
    window.addEventListener('pointerup', handleGlobalUp);
    window.addEventListener('pointercancel', handleGlobalUp);

    return () => {
      mq.removeEventListener('change', onMotion);
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('pointermove', handleGlobalMove);
      window.removeEventListener('pointerup', handleGlobalUp);
      window.removeEventListener('pointercancel', handleGlobalUp);
      if (stateRef.current.rafId !== null) {
        window.cancelAnimationFrame(stateRef.current.rafId);
        stateRef.current.rafId = null;
      }
      if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
      if (capTimerRef.current !== null) window.clearTimeout(capTimerRef.current);
    };
  }, [N, measure, shouldLoop, wake]);

  useEffect(() => {
    stateRef.current.isOpen = detailOpen;
    wake();
  }, [detailOpen, wake]);

  const goToTarget = useCallback(
    (target: number) => {
      if (N <= 1) return;
      const st = stateRef.current;
      if (shouldLoop) {
        st.T = target;
      } else {
        st.T = ((target % N) + N) % N;
      }
      wake();
    },
    [N, shouldLoop, wake],
  );

  const stepBy = useCallback(
    (delta: -1 | 1) => {
      if (N <= 1) return;
      const st = stateRef.current;
      const base = Math.round(st.T);
      if (shouldLoop) {
        st.T = base + delta;
      } else {
        st.T = (((base + delta) % N) + N) % N;
      }
      wake();
    },
    [N, shouldLoop, wake],
  );

  const openActiveDetail = useCallback(() => {
    const st = stateRef.current;
    st.T = Math.round(st.T);
    setDetailOpen(true);
  }, []);

  if (N === 0) return null;

  const activeEntry = entries[caption.currentIndex] ?? entries[0];
  const prevEntry = caption.prevIndex !== null ? entries[caption.prevIndex] ?? null : null;
  const dirAttr = caption.dir >= 0 ? 'next' : 'prev';

  return (
    <section
      className="anais-carousel-section"
      aria-roledescription="carousel"
      aria-label="Estante de edições dos Anais da SECIMED"
    >
      <div
        ref={shelfRef}
        className="anais-shelf"
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button !== 0 || N <= 1) return;
          if ((e.target as HTMLElement).closest('button')) return;
          const st = stateRef.current;
          st.dragging = true;
          st.dragMoved = false;
          st.dx0 = e.clientX;
          st.T0 = st.T;
        }}
        onPointerLeave={() => {
          stateRef.current.hover = -1;
          stateRef.current.hasPointer = false;
          wake();
        }}
        onWheel={(e) => {
          // Intercepta apenas rolagem horizontal para preservar a rolagem vertical da página.
          if (detailOpen || N <= 1 || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
          const st = stateRef.current;
          let nextT = st.T + (e.deltaX / (st.ws + st.gap)) * 0.55;
          if (!shouldLoop) {
            nextT = Math.max(-0.25, Math.min(N - 0.75, nextT));
          }
          st.T = nextT;
          wake();
          if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
          wheelTimerRef.current = window.setTimeout(() => {
            const rounded = Math.round(st.T);
            st.T = shouldLoop ? rounded : Math.max(0, Math.min(N - 1, rounded));
            wake();
          }, 150);
        }}
        onKeyDown={(e) => {
          if (detailOpen) return;
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            stepBy(1);
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            stepBy(-1);
          } else if (e.key === 'Enter' || e.key === ' ') {
            if ((e.target as HTMLElement).closest('button')) return;
            e.preventDefault();
            openActiveDetail();
          }
        }}
      >
        <div ref={stageRef} className="anais-stage">
          {slotEntries.map((entry) => (
            <div
              key={entry.slotKey}
              ref={(el) => {
                bookRefs.current[entry.v] = el;
              }}
              className="anais-book"
              aria-hidden={entry.isClone || undefined}
              role="group"
              aria-roledescription="slide"
              aria-label={`${entry.meta.editionLabel}, ${entry.meta.volumeLabel}, ${entry.meta.yearLabel}`}
              onPointerEnter={() => {
                stateRef.current.hover = entry.v;
                wake();
              }}
              onPointerLeave={() => {
                if (stateRef.current.hover === entry.v) {
                  stateRef.current.hover = -1;
                  wake();
                }
              }}
              onClick={() => {
                const st = stateRef.current;
                if (st.dragMoved) return;
                const r = shouldLoop ? wrapRelative(entry.v, st.s, totalSlots) : entry.v - st.s;
                if (Math.abs(r) < 0.5) {
                  openActiveDetail();
                } else {
                  goToTarget(Math.round(st.T + r));
                }
              }}
            >
              <div className="anais-face anais-face--spine">
                <AnaisSpineFace meta={entry.meta} palette={entry.palette} />
                <span
                  ref={(el) => {
                    spineShadeRefs.current[entry.v] = el;
                  }}
                  className="anais-face-shade"
                  aria-hidden="true"
                />
              </div>

              <div className="anais-face anais-face--cover">
                <AnaisCoverFace
                  edition={entry.edition}
                  meta={entry.meta}
                  palette={entry.palette}
                />
                <span
                  ref={(el) => {
                    coverShadeRefs.current[entry.v] = el;
                  }}
                  className="anais-face-shade"
                  aria-hidden="true"
                />
              </div>
            </div>
          ))}
        </div>

        <button
          ref={openBtnRef}
          type="button"
          className="anais-open-btn"
          aria-label={`Abrir detalhes e PDF de ${activeEntry.meta.editionLabel}`}
          onClick={(e) => {
            e.stopPropagation();
            openActiveDetail();
          }}
        >
          <Icon name="menu_book" size={18} />
        </button>
      </div>

      <div className="anais-caption-row">
        {N > 1 ? (
          <button
            type="button"
            className="anais-arrow"
            aria-label="Edição anterior"
            onClick={() => stepBy(-1)}
          >
            <Icon name="arrow_back" size={20} />
          </button>
        ) : (
          <span aria-hidden="true" />
        )}

        <div className="anais-caption" aria-live="polite">
          <div className="anais-cap-line anais-cap-title">
            {prevEntry && (
              <span key={`out-t-${caption.seq}`} className="anais-cap-slot is-out" data-dir={dirAttr}>
                {prevEntry.meta.editionLabel}
              </span>
            )}
            <span key={`in-t-${caption.seq}`} className={`anais-cap-slot ${caption.seq > 0 ? 'is-in' : ''}`} data-dir={dirAttr}>
              {activeEntry.meta.editionLabel}
            </span>
          </div>

          <div className="anais-cap-line anais-cap-sub">
            {prevEntry && (
              <span key={`out-s-${caption.seq}`} className="anais-cap-slot is-out" data-dir={dirAttr}>
                {prevEntry.meta.volumeLabel} · ISSN {prevEntry.edition.issn}
              </span>
            )}
            <span key={`in-s-${caption.seq}`} className={`anais-cap-slot ${caption.seq > 0 ? 'is-in' : ''}`} data-dir={dirAttr}>
              {activeEntry.meta.volumeLabel} · ISSN {activeEntry.edition.issn}
            </span>
          </div>

          <div className="anais-cap-line anais-cap-year">
            {prevEntry && (
              <span key={`out-y-${caption.seq}`} className="anais-cap-slot is-out" data-dir={dirAttr}>
                {prevEntry.meta.yearLabel}
              </span>
            )}
            <span key={`in-y-${caption.seq}`} className={`anais-cap-slot ${caption.seq > 0 ? 'is-in' : ''}`} data-dir={dirAttr}>
              {activeEntry.meta.yearLabel}
            </span>
          </div>
        </div>

        {N > 1 ? (
          <button
            type="button"
            className="anais-arrow"
            aria-label="Próxima edição"
            onClick={() => stepBy(1)}
          >
            <Icon name="arrow_forward" size={20} />
          </button>
        ) : (
          <span aria-hidden="true" />
        )}
      </div>

      <AnaisDetailDialog
        open={detailOpen}
        edition={activeEntry.edition}
        meta={activeEntry.meta}
        palette={activeEntry.palette}
        onClose={() => setDetailOpen(false)}
      />
    </section>
  );
}
