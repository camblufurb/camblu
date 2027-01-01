import type { CSSProperties } from 'react';
import type { AnaisSpinePalette } from '../../types/domain';
import type { AnaisDisplayMeta } from '../../lib/anaisSpine';

interface AnaisSpineFaceProps {
  meta: AnaisDisplayMeta;
  palette: AnaisSpinePalette;
  className?: string;
}

/**
 * Lombada editorial dinâmica dos Anais da SECIMED em Castoro Titling:
 * ano na horizontal no topo, edição em romanos + SECIMED na vertical ao centro
 * e volume na horizontal na base, colorida a partir dos destaques da capa.
 */
export function AnaisSpineFace({ meta, palette, className = '' }: AnaisSpineFaceProps) {
  const style = {
    '--spine-bg': palette.background,
    '--spine-accent': palette.accent,
    '--spine-text': palette.text,
  } as CSSProperties;

  const isCompactVolume = meta.spineVolumeLabel.length > 7;

  return (
    <div className={`anais-spine ${className}`.trim()} style={style}>
      <span className="anais-spine-grain" aria-hidden="true" />
      <span className="anais-spine-band anais-spine-band--top" aria-hidden="true" />

      <div className="anais-spine-year">{meta.yearLabel}</div>

      <span className="anais-spine-rule" aria-hidden="true" />

      <div className="anais-spine-title-wrap">
        <span className="anais-spine-title">{meta.spineTitle}</span>
      </div>

      <span className="anais-spine-rule" aria-hidden="true" />

      <div className={`anais-spine-volume ${isCompactVolume ? 'is-compact' : ''}`}>
        {meta.spineVolumeLabel}
      </div>

      <span className="anais-spine-band anais-spine-band--bottom" aria-hidden="true" />
      <span className="anais-spine-sheen" aria-hidden="true" />
    </div>
  );
}
