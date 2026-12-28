import React from 'react';
import { M3_SHAPES, scaleSvgPathToUnitBox } from '../lib/m3Shapes';
import type { M3ShapeVariant } from '../types/domain';

const CLIP_SHAPE_MAP: Record<Exclude<M3ShapeVariant, 'circle'>, string> = {
  squircle: 'square',
  pill: 'pill',
  arch: 'arch',
  clover4: 'clover-4',
  clover8: 'clover-8',
  flower: 'flower',
  gem: 'gem',
  sunny: 'sunny',
  'very-sunny': 'very-sunny',
  'cookie-4': 'cookie-4',
  'cookie-6': 'cookie-6',
  'cookie-7': 'cookie-7',
  'cookie-9': 'cookie-9',
  'cookie-12': 'cookie-12',
  'soft-burst': 'soft-burst',
  puffy: 'puffy',
  'puffy-diamond': 'puffy-diamond',
  bun: 'bun',
  heart: 'heart',
  diamond: 'diamond',
  slanted: 'slanted',
  oval: 'oval',
  pentagon: 'pentagon',
};

const UNIT_CLIP_PATHS: Array<{ variant: Exclude<M3ShapeVariant, 'circle'>; unitPath: string }> = (
  Object.entries(CLIP_SHAPE_MAP) as [Exclude<M3ShapeVariant, 'circle'>, string][]
).map(([variant, shapeId]) => ({
  variant,
  unitPath: scaleSvgPathToUnitBox(M3_SHAPES[shapeId].path),
}));

export function resolveSafeM3Shape(shape: unknown): M3ShapeVariant {
  if (shape === 'circle') return 'circle';
  if (typeof shape === 'string' && shape in CLIP_SHAPE_MAP) {
    return shape as M3ShapeVariant;
  }
  return 'circle';
}

/**
 * Definições globais de clipPath SVG para as formas Material Design 3 Expressive (caminhos AOSP).
 * Pré-escaladas para coordenadas [0, 1] para que `clipPathUnits="objectBoundingBox"` funcione igualmente
 * em Chromium, Firefox e WebKit/Safari sem inconsistências de `<path transform>`.
 */
export function M3ShapeDefs() {
  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      focusable="false"
      style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}
    >
      <defs>
        {UNIT_CLIP_PATHS.map(({ variant, unitPath }) => (
          <clipPath key={variant} id={`m3-clip-${variant}`} clipPathUnits="objectBoundingBox">
            <path d={unitPath} />
          </clipPath>
        ))}
      </defs>
    </svg>
  );
}

interface ExpressiveShapeFrameProps {
  shape: M3ShapeVariant;
  hoverRotateDeg?: number;
  maxWidth?: string;
  fit?: 'photo' | 'logo';
  accentColors?: [string, string];
  children: React.ReactNode;
}

export function ExpressiveShapeFrame({
  shape,
  hoverRotateDeg = 4,
  maxWidth = '11rem',
  fit = 'photo',
  accentColors,
  children,
}: ExpressiveShapeFrameProps) {
  const safeShape = resolveSafeM3Shape(shape);
  const hasAccentGlow = Boolean(accentColors && accentColors[0] && accentColors[1]);
  return (
    <div
      className={`m3-shape-frame m3-shape--${safeShape} ${fit === 'logo' ? 'm3-shape-frame--logo' : ''} ${hasAccentGlow ? 'm3-shape-frame--accent-glow' : ''}`}
      style={
        {
          maxInlineSize: maxWidth,
          '--shape-hover-rotate': `${hoverRotateDeg}deg`,
          ...(hasAccentGlow
            ? {
                '--shape-accent-1': accentColors![0],
                '--shape-accent-2': accentColors![1],
              }
            : {}),
        } as React.CSSProperties
      }
    >
      <div className="m3-shape-clip">{children}</div>
    </div>
  );
}

export const M3_SHAPE_ROTATION: M3ShapeVariant[] = [
  'squircle',
  'clover4',
  'arch',
  'flower',
  'clover8',
  'gem',
  'pill',
  'sunny',
  'circle',
  'cookie-9',
  'soft-burst',
  'puffy',
  'very-sunny',
  'cookie-4',
];
