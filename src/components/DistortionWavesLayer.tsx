import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';

export type DistortionPhase = 'idle' | 'waiting' | 'sweeping';

interface SparkleSpec {
  x: string;
  y: string;
  size: string;
  color: string;
  delay: string;
}

// Posições determinísticas para evitar uso de Math.random() na renderização
const SPARKLES: SparkleSpec[] = [
  { x: '12%', y: '78%', size: '3px', color: '#a5f3fc', delay: '60ms' },
  { x: '21%', y: '66%', size: '2px', color: '#ffffff', delay: '180ms' },
  { x: '29%', y: '84%', size: '3.5px', color: '#f0abfc', delay: '40ms' },
  { x: '37%', y: '56%', size: '2.5px', color: '#fde047', delay: '260ms' },
  { x: '44%', y: '73%', size: '2px', color: '#ffffff', delay: '130ms' },
  { x: '52%', y: '61%', size: '3.5px', color: '#86efac', delay: '90ms' },
  { x: '59%', y: '82%', size: '2.5px', color: '#c4b5fd', delay: '220ms' },
  { x: '67%', y: '69%', size: '3px', color: '#f9a8d4', delay: '150ms' },
  { x: '75%', y: '58%', size: '2px', color: '#ffffff', delay: '310ms' },
  { x: '84%', y: '76%', size: '3.5px', color: '#67e8f9', delay: '110ms' },
  { x: '90%', y: '63%', size: '2.5px', color: '#fde68a', delay: '280ms' },
  { x: '16%', y: '44%', size: '2.5px', color: '#bef264', delay: '360ms' },
  { x: '31%', y: '34%', size: '3px', color: '#e9d5ff', delay: '410ms' },
  { x: '48%', y: '41%', size: '2px', color: '#ffffff', delay: '340ms' },
  { x: '63%', y: '32%', size: '3px', color: '#f9a8d4', delay: '460ms' },
  { x: '79%', y: '38%', size: '2.5px', color: '#7dd3fc', delay: '390ms' },
  { x: '25%', y: '22%', size: '2px', color: '#fef08a', delay: '500ms' },
  { x: '71%', y: '20%', size: '2.5px', color: '#f0abfc', delay: '530ms' },
];

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  return reduced;
}

/**
 * Gera e anima em 60fps o filtro SVG de deslocamento líquido (<feTurbulence> + <feDisplacementMap>)
 * apenas durante 'waiting' (pulso contínuo) e 'sweeping' (onda ascendente de confirmação).
 */
export function useDistortionFilter(phase: DistortionPhase, reducedMotion: boolean) {
  const rawId = useId();
  const filterId = `dw-warp-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const turbRef = useRef<SVGFETurbulenceElement | null>(null);
  const dispRef = useRef<SVGFEDisplacementMapElement | null>(null);

  useEffect(() => {
    const turb = turbRef.current;
    const disp = dispRef.current;
    if (!turb || !disp) return;

    if (phase === 'idle' || reducedMotion || typeof window === 'undefined') {
      disp.setAttribute('scale', '0');
      turb.setAttribute('baseFrequency', '0.012 0.055');
      return;
    }

    let rafId = 0;
    const start = window.performance.now();

    const tick = (now: number) => {
      const elapsed = now - start;

      if (phase === 'waiting') {
        // Pulso orgânico suave enquanto aguarda confirmação do Stripe
        const cycle = (elapsed % 2100) / 2100;
        const pulse = Math.pow(Math.sin(cycle * Math.PI), 2);
        const ripple = Math.sin(elapsed / 260) * 0.004;
        const freqX = (0.008 + pulse * 0.009 + ripple * 0.5).toFixed(4);
        const freqY = (0.036 + pulse * 0.032 + ripple).toFixed(4);
        const scale = (1.5 + pulse * 10.5).toFixed(2);
        turb.setAttribute('baseFrequency', `${freqX} ${freqY}`);
        disp.setAttribute('scale', scale);
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      // Varredura dramática de confirmação (0 -> pico 24 -> 0 em ~1180ms)
      const t = Math.min(1, elapsed / 1180);
      const envelope = Math.sin(t * Math.PI);
      const sharpPeak = Math.pow(envelope, 1.35);
      const freqX = (0.008 + sharpPeak * 0.018).toFixed(4);
      const freqY = (0.042 + sharpPeak * 0.058).toFixed(4);
      const scale = (sharpPeak * 24).toFixed(2);
      turb.setAttribute('baseFrequency', `${freqX} ${freqY}`);
      disp.setAttribute('scale', scale);

      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        disp.setAttribute('scale', '0');
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      disp.setAttribute('scale', '0');
    };
  }, [phase, reducedMotion]);

  const filterUrl = phase !== 'idle' && !reducedMotion ? `url(#${filterId})` : undefined;

  const filterDefs = (
    <svg
      aria-hidden="true"
      width="0"
      height="0"
      style={{ position: 'absolute', pointerEvents: 'none', overflow: 'hidden' }}
    >
      <defs>
        <filter id={filterId} x="-8%" y="-8%" width="116%" height="116%" colorInterpolationFilters="sRGB">
          <feTurbulence
            ref={turbRef}
            type="fractalNoise"
            baseFrequency="0.012 0.055"
            numOctaves={2}
            seed={11}
            result="noise"
          />
          <feDisplacementMap
            ref={dispRef}
            in="SourceGraphic"
            in2="noise"
            scale={0}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  );

  return { filterUrl, filterDefs };
}

export function DistortionWavesOverlay({ phase }: { phase: DistortionPhase }) {
  return (
    <div className="dw-overlay" data-phase={phase} aria-hidden="true">
      <div className="dw-pulse-aura" />
      <div className="dw-pulse-band" />
      <div className="dw-sweep-band">
        <div className="dw-sweep-chroma" />
      </div>
      <div className="dw-corner-glow" />
      <div className="dw-sparkles">
        {SPARKLES.map((sp, idx) => (
          <span
            key={idx}
            className="dw-sparkle"
            style={
              {
                '--sp-x': sp.x,
                '--sp-y': sp.y,
                '--sp-size': sp.size,
                '--sp-color': sp.color,
                '--sp-delay': sp.delay,
              } as CSSProperties
            }
          />
        ))}
      </div>
      <div className="dw-edge-beam" />
    </div>
  );
}
