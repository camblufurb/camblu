import {
  M3_SHAPES,
  M3_LOADING_SEQUENCE_IDS,
  resampleShapeForMorph,
  coordsToSvgPath,
} from './m3Shapes';

/**
 * Indicador de carregamento Material Design 3 Expressive (<m3-loading-indicator>).
 * Alterna continuamente entre as 7 formas oficiais do M3 (SoftBurst, Cookie9Sided,
 * Pentagon, Pill, Sunny, Cookie4Sided e Oval) com física de mola amortecida
 * e impulsos rotacionais sincronizados. Respeita `prefers-reduced-motion` e pode ser
 * importado com segurança em ambientes Node/Vitest/SSR onde `HTMLElement` é indefinido.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const MORPH_SEGMENTS = 48;
const STEP_DURATION_MS = 650;
const MORPH_ACTIVE_RATIO = 0.82;

interface RgbColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface FrameReceiver {
  _applyFrame(pathStr: string, transformStr: string): void;
}

function parseRgb(colorStr: string): RgbColor | null {
  if (!colorStr) return null;
  const m = colorStr.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] !== undefined ? Number(m[4]) : 1,
  };
}

function mixRgb(c: RgbColor, targetR: number, targetG: number, targetB: number, amount: number): string {
  const r = Math.round(c.r + (targetR - c.r) * amount);
  const g = Math.round(c.g + (targetG - c.g) * amount);
  const b = Math.round(c.b + (targetB - c.b) * amount);
  return `rgb(${r}, ${g}, ${b})`;
}

function getLuminance(c: RgbColor): number {
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}

function getChroma(c: RgbColor): number {
  return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
}

const SHAPE_COORDS = M3_LOADING_SEQUENCE_IDS.map((id) =>
  resampleShapeForMorph(M3_SHAPES[id].path, MORPH_SEGMENTS, 9),
);
export const STATIC_REDUCED_MOTION_PATH = coordsToSvgPath(SHAPE_COORDS[1]);

export function springEase(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return 1 - Math.exp(-6.2 * u) * (Math.cos(9.8 * u) + 0.32 * Math.sin(9.8 * u));
}

const activeInstances = new Set<FrameReceiver>();
let rafId: number | null = null;
const scratchCoords = new Float32Array(2 + MORPH_SEGMENTS * 6);

function tickAll(now: number) {
  if (activeInstances.size === 0) {
    rafId = null;
    return;
  }

  const totalSteps = now / STEP_DURATION_MS;
  const stepIndex = Math.floor(totalSteps);
  const fromIdx = stepIndex % SHAPE_COORDS.length;
  const toIdx = (stepIndex + 1) % SHAPE_COORDS.length;
  const rawFraction = totalSteps - stepIndex;
  const morphU = Math.min(1, rawFraction / MORPH_ACTIVE_RATIO);
  const eased = springEase(morphU);

  const fromCoords = SHAPE_COORDS[fromIdx];
  const toCoords = SHAPE_COORDS[toIdx];
  for (let i = 0; i < scratchCoords.length; i++) {
    scratchCoords[i] = fromCoords[i] + (toCoords[i] - fromCoords[i]) * eased;
  }
  const pathStr = coordsToSvgPath(scratchCoords);
  const angleDeg = (stepIndex * 90 + eased * 90 + (now / 1000) * 45) % 360;
  const transformStr = `rotate(${angleDeg.toFixed(2)}deg)`;

  for (const instance of activeInstances) {
    instance._applyFrame(pathStr, transformStr);
  }

  rafId = requestAnimationFrame(tickAll);
}

function startLoopIfNeeded(instance: FrameReceiver) {
  activeInstances.add(instance);
  if (rafId === null && typeof requestAnimationFrame !== 'undefined') {
    rafId = requestAnimationFrame(tickAll);
  }
}

function stopLoopFor(instance: FrameReceiver) {
  activeInstances.delete(instance);
  if (activeInstances.size === 0 && rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

const TEMPLATE_STYLE = `
  :host {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--m3-loading-indicator-size, 48px);
    height: var(--m3-loading-indicator-size, 48px);
    color: var(--camblu-action-blue, #3b82f7);
    vertical-align: middle;
    flex-shrink: 0;
    box-sizing: border-box;
    user-select: none;
  }
  :host([hidden]),
  :host(.hidden) {
    display: none !important;
  }
  :host([contained]) {
    background-color: var(--m3-loading-indicator-container-color, var(--camblu-action-blue-container, #dbeafe));
    color: var(--m3-loading-indicator-color, var(--camblu-action-blue, #3b82f7));
    border-radius: 9999px;
  }
  .m3-li-svg {
    width: 100%;
    height: 100%;
    display: block;
    transform-origin: center;
    will-change: transform;
  }
  :host([contained]) .m3-li-svg {
    width: 79.1667%;
    height: 79.1667%;
  }
  .m3-li-path {
    fill: var(--m3-loading-indicator-color, currentColor);
  }
`;

export function registerM3LoadingIndicator() {
  if (
    typeof window === 'undefined' ||
    typeof HTMLElement === 'undefined' ||
    typeof customElements === 'undefined' ||
    customElements.get('m3-loading-indicator')
  ) {
    return;
  }

  class M3LoadingIndicatorElement extends HTMLElement implements FrameReceiver {
    private _reducedMotionQuery: MediaQueryList | null;
    private _onMotionChange: () => void;
    private _rendered = false;
    private _svgEl: SVGSVGElement | null = null;
    private _pathEl: SVGPathElement | null = null;

    static get observedAttributes() {
      return ['size', 'hidden', 'class', 'contained'];
    }

    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this._reducedMotionQuery = window.matchMedia
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
      this._onMotionChange = () => this._syncMotionState();
    }

    connectedCallback() {
      if (!this.hasAttribute('role') && this.getAttribute('aria-hidden') !== 'true') {
        this.setAttribute('role', 'progressbar');
      }
      if (!this.hasAttribute('aria-label') && this.getAttribute('aria-hidden') !== 'true') {
        this.setAttribute('aria-label', 'Carregando');
      }

      this._applySizeAttr();
      this._applyButtonContrast();
      this._render();
      this._syncMotionState();

      this._reducedMotionQuery?.addEventListener?.('change', this._onMotionChange);
    }

    disconnectedCallback() {
      stopLoopFor(this);
      this._reducedMotionQuery?.removeEventListener?.('change', this._onMotionChange);
    }

    attributeChangedCallback(name: string) {
      if (name === 'size') {
        this._applySizeAttr();
      } else if (name === 'contained') {
        this._applyButtonContrast();
      } else if (name === 'hidden' || name === 'class') {
        this._syncMotionState();
      }
    }

    private _applySizeAttr() {
      const size = this.getAttribute('size');
      if (size) {
        this.style.setProperty('--m3-loading-indicator-size', size);
      } else {
        this.style.removeProperty('--m3-loading-indicator-size');
      }
    }

    private _applyButtonContrast() {
      if (this.hasAttribute('contained') || !window.getComputedStyle) return;
      const inlineColor = this.style.getPropertyValue('--m3-loading-indicator-color').trim();
      if (inlineColor && inlineColor.toLowerCase() !== 'currentcolor') return;

      const btn = this.closest('button, [role="button"], .m3-btn');
      if (!btn) return;

      const btnStyle = window.getComputedStyle(btn);
      const bg = parseRgb(btnStyle.backgroundColor);
      const fg = parseRgb(btnStyle.color);

      if (bg && bg.a > 0.15 && getLuminance(bg) < 0.48) {
        const base = getChroma(bg) >= 15 ? bg : fg || bg;
        this.style.setProperty('--m3-loading-indicator-color', mixRgb(base, 255, 255, 255, 0.82));
      } else {
        const base = fg && (!bg || bg.a <= 0.15 || getChroma(fg) >= getChroma(bg)) ? fg : bg;
        if (base) {
          this.style.setProperty('--m3-loading-indicator-color', mixRgb(base, 0, 0, 0, 0.45));
        }
      }
    }

    private _render() {
      if (this._rendered || !this.shadowRoot) return;
      this._rendered = true;

      const styleEl = document.createElement('style');
      styleEl.textContent = TEMPLATE_STYLE;

      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'm3-li-svg');
      svg.setAttribute('viewBox', '0 0 100 100');
      svg.setAttribute('aria-hidden', 'true');

      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('class', 'm3-li-path');
      path.setAttribute('d', STATIC_REDUCED_MOTION_PATH);

      svg.appendChild(path);
      this.shadowRoot.append(styleEl, svg);
      this._svgEl = svg;
      this._pathEl = path;
    }

    private _syncMotionState() {
      const isHidden = this.hasAttribute('hidden') || this.classList.contains('hidden');
      if (isHidden) {
        stopLoopFor(this);
        return;
      }

      if (this._reducedMotionQuery?.matches) {
        stopLoopFor(this);
        this._applyFrame(STATIC_REDUCED_MOTION_PATH, 'rotate(0deg)');
      } else {
        startLoopIfNeeded(this);
      }
    }

    _applyFrame(pathStr: string, transformStr: string) {
      if (!this._pathEl || !this._svgEl) return;
      this._pathEl.setAttribute('d', pathStr);
      this._svgEl.style.transform = transformStr;
    }
  }

  customElements.define('m3-loading-indicator', M3LoadingIndicatorElement);
}
