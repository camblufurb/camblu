import React, { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { formatBrlFromCents } from '../lib/validators';
import {
  DistortionWavesOverlay,
  useDistortionFilter,
  usePrefersReducedMotion,
  type DistortionPhase,
} from './DistortionWavesLayer';
import { Icon } from './Icon';
import { M3LoadingIndicator } from './M3LoadingIndicator';

export type PaymentConfirmationPhase = 'confirm' | 'waiting' | 'confirmed' | 'error';

export interface PaymentSummaryRow {
  label: string;
  value: string;
}

export interface PaymentConfirmationDialogProps {
  open: boolean;
  phase: PaymentConfirmationPhase;
  avatarUrl?: string;
  avatarIcon?: string;
  avatarAccent?: string;
  preLabel: string;
  confirmedPreLabel: string;
  subject: string;
  amountCents: number;
  rows: PaymentSummaryRow[];
  confirmedRow?: PaymentSummaryRow;
  statusLabel?: string;
  confirmLabel?: string;
  doneLabel?: string;
  secondaryDoneLabel?: string;
  errorMessage?: string | null;
  onConfirm?: () => void;
  onDone: () => void;
  onSecondaryDone?: () => void;
  onClose: () => void;
}

const SWEEP_SWAP_MS = 460;
const SWEEP_TOTAL_MS = 1880;

export function formatConfirmationTime(date: Date = new Date()): string {
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export function PaymentConfirmationDialog({
  open,
  phase,
  avatarUrl,
  avatarIcon = 'shopping_bag',
  avatarAccent,
  preLabel,
  confirmedPreLabel,
  subject,
  amountCents,
  rows,
  confirmedRow,
  statusLabel = 'Aguardando confirmação do Stripe...',
  confirmLabel = 'Confirmar',
  doneLabel = 'Concluir',
  secondaryDoneLabel,
  errorMessage,
  onConfirm,
  onDone,
  onSecondaryDone,
  onClose,
}: PaymentConfirmationDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const reducedMotion = usePrefersReducedMotion();

  const [avatarFailed, setAvatarFailed] = useState(false);
  const [visualPhase, setVisualPhase] = useState<'confirm' | 'waiting' | 'sweeping' | 'confirmed' | 'error'>(phase);
  const [showConfirmedCopy, setShowConfirmedCopy] = useState(phase === 'confirmed');
  const prevPhaseRef = useRef<PaymentConfirmationPhase>(phase);

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUrl]);

  // Abre/fecha o <dialog> nativo top-layer
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Orquestra a transição: waiting -> sweeping (onda cromática sobe) -> troca de conteúdo no meio -> confirmed
  useEffect(() => {
    if (!open) {
      prevPhaseRef.current = phase;
      setVisualPhase(phase);
      setShowConfirmedCopy(phase === 'confirmed');
      return;
    }

    const prev = prevPhaseRef.current;
    prevPhaseRef.current = phase;

    if (phase === 'confirmed' && prev !== 'confirmed') {
      if (reducedMotion) {
        setVisualPhase('confirmed');
        setShowConfirmedCopy(true);
        return;
      }

      setVisualPhase('sweeping');
      setShowConfirmedCopy(false);

      const swapTimer = window.setTimeout(() => {
        setShowConfirmedCopy(true);
      }, SWEEP_SWAP_MS);

      const finishTimer = window.setTimeout(() => {
        setVisualPhase('confirmed');
      }, SWEEP_TOTAL_MS);

      return () => {
        window.clearTimeout(swapTimer);
        window.clearTimeout(finishTimer);
      };
    }

    setVisualPhase(phase);
    setShowConfirmedCopy(phase === 'confirmed');
    return undefined;
  }, [open, phase, reducedMotion]);

  const distortionPhase: DistortionPhase =
    visualPhase === 'waiting' ? 'waiting' : visualPhase === 'sweeping' ? 'sweeping' : 'idle';

  const { filterUrl, filterDefs } = useDistortionFilter(distortionPhase, reducedMotion);

  const displayRows = showConfirmedCopy && confirmedRow
    ? rows.map((row, idx) => (idx === 1 ? confirmedRow : row))
    : rows;

  const isWaiting = visualPhase === 'waiting';
  const isError = visualPhase === 'error';
  const isSweeping = visualPhase === 'sweeping';
  const isWaveLocking = isWaiting || (isSweeping && !showConfirmedCopy);
  const showAvatarImg = Boolean(avatarUrl && !avatarFailed);

  const handleBackdropClick = (e: React.MouseEvent<HTMLDialogElement>) => {
    if (e.target === dialogRef.current && !isWaveLocking) {
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="dw-dialog"
      aria-labelledby={titleId}
      aria-busy={isWaveLocking || undefined}
      onCancel={(e) => {
        if (isWaveLocking) {
          e.preventDefault();
          return;
        }
        onClose();
      }}
      onClick={handleBackdropClick}
    >
      {filterDefs}

      <div className="dw-card" data-phase={visualPhase}>
        {!isWaveLocking && (
          <button
            type="button"
            className="dw-close-btn"
            aria-label="Fechar janela de pagamento"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        )}

        <DistortionWavesOverlay phase={distortionPhase} />

        <div className="dw-card-content" style={{ filter: filterUrl }}>
          <div className="dw-header">
            <div className="dw-avatar-stage">
              <div
                className="dw-avatar-ring"
                data-hidden={showConfirmedCopy || isError}
                style={
                  avatarAccent
                    ? ({ '--dw-avatar-accent': avatarAccent } as CSSProperties)
                    : undefined
                }
              >
                {showAvatarImg ? (
                  <img
                    src={avatarUrl}
                    alt=""
                    aria-hidden="true"
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                  />
                ) : (
                  <Icon name={avatarIcon} filled size={26} />
                )}
              </div>

              <div className="dw-check-circle" data-visible={showConfirmedCopy} aria-hidden={!showConfirmedCopy}>
                <Icon name="check" size={30} />
              </div>

              {isError && (
                <div className="dw-error-circle" aria-hidden="true">
                  <Icon name="priority_high" size={28} />
                </div>
              )}
            </div>

            <p id={titleId} className="dw-subtitle">
              {isError
                ? 'Não foi possível concluir em'
                : showConfirmedCopy
                  ? confirmedPreLabel
                  : preLabel}{' '}
              <strong>{subject}</strong>
            </p>

            <strong className="dw-amount">{formatBrlFromCents(amountCents)}</strong>
          </div>

          <div className="dw-details-box" role="list" aria-label="Resumo do pagamento">
            {displayRows.map((row) => (
              <div key={row.label} className="dw-detail-row" role="listitem">
                <span className="dw-detail-label">{row.label}</span>
                <span className="dw-detail-value">{row.value}</span>
              </div>
            ))}
          </div>

          {isWaiting && (
            <div className="dw-status-line" role="status" aria-live="polite">
              <M3LoadingIndicator
                size="18px"
                decorative
                style={{ '--m3-loading-indicator-color': '#86efac' } as CSSProperties}
              />
              <span>{statusLabel}</span>
            </div>
          )}

          {isError && errorMessage && (
            <p className="dw-error-note" role="alert">
              {errorMessage}
            </p>
          )}

          <div className="dw-actions">
            {showConfirmedCopy ? (
              <>
                <button type="button" className="dw-primary-btn" onClick={onDone}>
                  <span>{doneLabel}</span>
                </button>
                {secondaryDoneLabel && onSecondaryDone && (
                  <button type="button" className="dw-secondary-btn" onClick={onSecondaryDone}>
                    <span>{secondaryDoneLabel}</span>
                  </button>
                )}
              </>
            ) : isError ? (
              <>
                {onConfirm && (
                  <button type="button" className="dw-primary-btn" onClick={onConfirm}>
                    <span>Tentar novamente</span>
                  </button>
                )}
                <button type="button" className="dw-secondary-btn" onClick={onClose}>
                  <span>Fechar</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                className="dw-primary-btn"
                disabled={isWaveLocking}
                onClick={onConfirm}
              >
                {isWaveLocking ? (
                  <>
                    <M3LoadingIndicator
                      size="18px"
                      decorative
                      style={{ '--m3-loading-indicator-color': '#0d1311' } as CSSProperties}
                    />
                    <span>Confirmando...</span>
                  </>
                ) : (
                  <span>{confirmLabel}</span>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
