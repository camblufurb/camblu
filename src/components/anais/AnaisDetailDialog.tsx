import React, { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { AnaisCoverFace } from './AnaisCoverFace';
import { safeExternalUrl } from '../../lib/validators';
import type { AnaisEdition, AnaisSpinePalette } from '../../types/domain';
import type { AnaisDisplayMeta } from '../../lib/anaisSpine';

interface AnaisDetailDialogProps {
  open: boolean;
  edition: AnaisEdition | null;
  meta: AnaisDisplayMeta | null;
  palette: AnaisSpinePalette | null;
  onClose: () => void;
}

/**
 * Folha editorial de detalhe da edição selecionada (em `<dialog>` nativo sem `backdrop-filter: blur`),
 * com entrada/saída acelerada por GPU e revelação orgânica da capa antes da abertura do PDF.
 */
export function AnaisDetailDialog({
  open,
  edition,
  meta,
  palette,
  onClose,
}: AnaisDetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [closing, setClosing] = useState(false);
  const lastContentRef = useRef<{
    edition: AnaisEdition;
    meta: AnaisDisplayMeta;
    palette: AnaisSpinePalette;
  } | null>(null);

  if (open && edition && meta && palette) {
    lastContentRef.current = { edition, meta, palette };
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setClosing(false);
      if (!dialog.open) {
        dialog.showModal();
      }
      return;
    }

    if (dialog.open) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced) {
        dialog.close();
        return;
      }
      setClosing(true);
      const timer = window.setTimeout(() => {
        setClosing(false);
        if (dialog.open) {
          dialog.close();
        }
      }, 170);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === dialogRef.current) {
      onClose();
    }
  };

  const payload = open && edition && meta && palette ? { edition, meta, palette } : lastContentRef.current;

  return (
    <dialog
      ref={dialogRef}
      className={`anais-dialog ${closing ? 'is-closing' : ''}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={handleBackdropClick}
    >
      {payload && (
        <div className="anais-dialog-surface">
          <button
            type="button"
            className="anais-dialog-close m3-icon-btn"
            aria-label="Fechar detalhes da edição"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>

          <div className="anais-dialog-grid">
            <div className="anais-dialog-copy">
              <span className="anais-dialog-kicker">
                {payload.meta.editionLabel} · {payload.meta.volumeLabel}
              </span>
              <h2 id={titleId} className="anais-dialog-title">
                {payload.edition.editionTitle}
              </h2>
              <p className="anais-dialog-meta">
                Ano {payload.meta.yearLabel} · ISSN {payload.edition.issn}
              </p>
              <p className="anais-dialog-summary">{payload.edition.summary}</p>
              <div className="anais-dialog-actions">
                <a
                  href={safeExternalUrl(payload.edition.pdfUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="m3-btn m3-btn--filled"
                >
                  <Icon name="picture_as_pdf" size={18} />
                  <span>Abrir PDF da Edição</span>
                </a>
              </div>
            </div>

            <div className="anais-dialog-poster-wrap">
              <div className="anais-dialog-poster">
                <AnaisCoverFace
                  edition={payload.edition}
                  meta={payload.meta}
                  palette={payload.palette}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
