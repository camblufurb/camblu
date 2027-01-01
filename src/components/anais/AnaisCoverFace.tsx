import type { CSSProperties } from 'react';
import type { AnaisEdition, AnaisSpinePalette } from '../../types/domain';
import type { AnaisDisplayMeta } from '../../lib/anaisSpine';

interface AnaisCoverFaceProps {
  edition: AnaisEdition;
  meta: AnaisDisplayMeta;
  palette: AnaisSpinePalette;
  className?: string;
}

/**
 * Capa frontal dos Anais: exibe a imagem enviada no `/back` quando disponível
 * ou uma encadernação tipográfica em Castoro Titling harmonizada com a lombada.
 */
export function AnaisCoverFace({ edition, meta, palette, className = '' }: AnaisCoverFaceProps) {
  const style = {
    '--spine-bg': palette.background,
    '--spine-accent': palette.accent,
    '--spine-text': palette.text,
  } as CSSProperties;

  if (edition.coverImageUrl) {
    return (
      <div className={`anais-cover anais-cover--photo ${className}`.trim()} style={style}>
        <img
          src={edition.coverImageUrl}
          alt={`Capa ${edition.editionTitle}`}
          className="anais-cover-img"
          draggable={false}
          loading="eager"
          decoding="async"
        />
        <span className="anais-cover-hinge" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className={`anais-cover anais-cover--editorial ${className}`.trim()} style={style}>
      <span className="anais-spine-grain" aria-hidden="true" />
      <div className="anais-cover-frame">
        <span className="anais-cover-kicker">Anais</span>
        <div className="anais-cover-emblem">
          <span className="anais-cover-roman">{meta.editionRoman || meta.yearLabel}</span>
          <span className="anais-cover-name">SECIMED</span>
          <span className="anais-cover-divider" aria-hidden="true" />
          <span className="anais-cover-sub">Medicina FURB</span>
        </div>
        <div className="anais-cover-foot">
          <span>{meta.volumeLabel}</span>
          <span>{meta.yearLabel}</span>
          <span>ISSN {edition.issn}</span>
        </div>
      </div>
      <span className="anais-cover-hinge" aria-hidden="true" />
    </div>
  );
}
