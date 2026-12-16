import React from 'react';
import { M3_SHAPES } from '../lib/m3Shapes';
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

/**
 * Global SVG clipPath definitions for Material Design 3 Expressive Shapes (AOSP paths).
 * Mounted once at the root of the application.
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
        {(Object.entries(CLIP_SHAPE_MAP) as [Exclude<M3ShapeVariant, 'circle'>, string][]).map(
          ([variant, shapeId]) => (
            <clipPath key={variant} id={`m3-clip-${variant}`} clipPathUnits="objectBoundingBox">
              <path d={M3_SHAPES[shapeId].path} transform="scale(0.01)" />
            </clipPath>
          ),
        )}
      </defs>
    </svg>
  );
}

interface ExpressiveShapeFrameProps {
  shape: M3ShapeVariant;
  hoverRotateDeg?: number;
  maxWidth?: string;
  fit?: 'photo' | 'logo';
  children: React.ReactNode;
}

export function ExpressiveShapeFrame({
  shape,
  hoverRotateDeg = 4,
  maxWidth = '11rem',
  fit = 'photo',
  children,
}: ExpressiveShapeFrameProps) {
  return (
    <div
      className={`m3-shape-frame m3-shape--${shape} ${fit === 'logo' ? 'm3-shape-frame--logo' : ''}`}
      style={
        {
          maxInlineSize: maxWidth,
          '--shape-hover-rotate': `${hoverRotateDeg}deg`,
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
