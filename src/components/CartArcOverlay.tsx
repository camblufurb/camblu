import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { cryptoRandomToken } from '../lib/cryptoRandom';
import { CAMBLU_CLEAN_CREST_URL } from '../lib/shopHelpers';
import type { ShopProduct } from '../types/domain';

export interface ArcPoint {
  x: number;
  y: number;
}

export interface ArcLaunchParams {
  imageUrl: string;
  originEl?: Element | null;
  originRect?: DOMRect | null;
}

interface ActiveFlight {
  id: string;
  imageUrl: string;
  start: ArcPoint;
  end: ArcPoint;
}

interface CartArcContextValue {
  launchCartArc: (params: ArcLaunchParams) => void;
}

const CartArcContext = createContext<CartArcContextValue | null>(null);

export function resolveProductIsolatedImage(product: Pick<ShopProduct, 'isolatedImageUrl' | 'imageBlocks' | 'images'>): string {
  return (
    product.isolatedImageUrl ||
    product.imageBlocks?.studio_gradient?.[0] ||
    product.images?.[0] ||
    CAMBLU_CLEAN_CREST_URL
  );
}

/**
 * Amostra uma curva de Bézier quadrática (arco parabólico elevado) para keyframes GPU-composited.
 */
export function computeArcKeyframes(
  start: ArcPoint,
  end: ArcPoint,
  viewportHeight = 800,
  steps = 20,
): Keyframe[] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy);
  const arcLift = Math.max(84, Math.min(200, distance * 0.36));
  const minApexY = Math.max(28, Math.min(viewportHeight * 0.08, 64));

  // Desloca o ponto de controle ligeiramente para acentuar o arco quando o lançamento vem da direita/centro
  const control: ArcPoint = {
    x: start.x + dx * 0.42,
    y: Math.max(minApexY, Math.min(start.y, end.y) - arcLift),
  };

  const tiltDirection = dx >= 0 ? 1 : -1;
  const frames: Keyframe[] = [];

  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const inv = 1 - t;
    const x = inv * inv * start.x + 2 * inv * t * control.x + t * t * end.x;
    const y = inv * inv * start.y + 2 * inv * t * control.y + t * t * end.y;

    let scale: number;
    if (t < 0.16) {
      scale = 0.62 + (t / 0.16) * 0.56; // pop inicial 0.62 -> 1.18
    } else if (t < 0.85) {
      const p = (t - 0.16) / 0.69;
      scale = 1.18 - p * 0.68; // encolhe suavemente até 0.50
    } else {
      const p = (t - 0.85) / 0.15;
      scale = 0.5 - p * 0.28; // cai dentro do ícone em 0.22
    }

    const rotateDeg = tiltDirection * Math.sin(t * Math.PI) * 18;
    const opacity = t < 0.82 ? 1 : Math.max(0, 1 - (t - 0.82) / 0.18);

    frames.push({
      offset: t,
      transform: `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)}) rotate(${rotateDeg.toFixed(1)}deg)`,
      opacity: Number(opacity.toFixed(3)),
    });
  }

  return frames;
}

function findVisibleCartTarget(): Element | null {
  if (typeof document === 'undefined') return null;

  const headerTarget = document.querySelector('[data-cart-target="header"]');
  if (headerTarget) {
    const rect = headerTarget.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight) {
      return headerTarget;
    }
  }

  const floatingTarget = document.querySelector('[data-cart-target="floating"]');
  if (floatingTarget) {
    const rect = floatingTarget.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return floatingTarget;
    }
  }

  return headerTarget ?? floatingTarget;
}

function pulseCartTarget(target: Element | null) {
  if (!target) return;
  target.removeAttribute('data-cart-bump');
  // Reinicia a animação CSS no próximo frame sem forçar layout global
  window.requestAnimationFrame(() => {
    target.setAttribute('data-cart-bump', 'true');
    window.setTimeout(() => {
      target.removeAttribute('data-cart-bump');
    }, 520);
  });
}

function ArcFlightItem({
  flight,
  onDone,
}: {
  flight: ActiveFlight;
  onDone: (id: string) => void;
}) {
  const elRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = elRef.current;
    if (!el || typeof el.animate !== 'function') {
      pulseCartTarget(findVisibleCartTarget());
      onDone(flight.id);
      return;
    }

    const duration = 690;
    const keyframes = computeArcKeyframes(flight.start, flight.end, window.innerHeight, 20);
    const anim = el.animate(keyframes, {
      duration,
      easing: 'cubic-bezier(0.24, 0.08, 0.3, 1)',
      fill: 'forwards',
    });

    const bumpTimer = window.setTimeout(() => {
      pulseCartTarget(findVisibleCartTarget());
    }, Math.round(duration * 0.88));

    anim.onfinish = () => {
      onDone(flight.id);
    };

    return () => {
      window.clearTimeout(bumpTimer);
      anim.cancel();
    };
  }, [flight, onDone]);

  return (
    <div ref={elRef} className="cart-arc-flight">
      <img src={flight.imageUrl} alt="" className="cart-arc-flight__img" />
    </div>
  );
}

export function CartArcProvider({ children }: { children: React.ReactNode }) {
  const [flights, setFlights] = useState<ActiveFlight[]>([]);

  const handleDone = useCallback((id: string) => {
    setFlights((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const launchCartArc = useCallback(({ imageUrl, originEl, originRect }: ArcLaunchParams) => {
    if (typeof window === 'undefined') return;

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      pulseCartTarget(findVisibleCartTarget());
      return;
    }

    const rect = originRect ?? originEl?.getBoundingClientRect();
    const start: ArcPoint = rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: window.innerWidth * 0.5, y: window.innerHeight * 0.65 };

    // Aguarda 1 frame para garantir que o ícone do carrinho no header esteja montado (ex.: indo de 0 -> 1 item)
    window.requestAnimationFrame(() => {
      const target = findVisibleCartTarget();
      const targetRect = target?.getBoundingClientRect();
      const end: ArcPoint = targetRect && targetRect.width > 0
        ? { x: targetRect.left + targetRect.width / 2, y: targetRect.top + targetRect.height / 2 }
        : { x: window.innerWidth - 68, y: 36 };

      const id = `arc-${Date.now()}-${cryptoRandomToken(4)}`;
      setFlights((prev) => [...prev.slice(-6), { id, imageUrl, start, end }]);
    });
  }, []);

  return (
    <CartArcContext.Provider value={{ launchCartArc }}>
      {children}
      <div className="cart-arc-layer" aria-hidden="true">
        {flights.map((flight) => (
          <ArcFlightItem key={flight.id} flight={flight} onDone={handleDone} />
        ))}
      </div>
    </CartArcContext.Provider>
  );
}

export function useCartArc(): CartArcContextValue {
  const ctx = useContext(CartArcContext);
  if (!ctx) {
    return { launchCartArc: () => {} };
  }
  return ctx;
}
