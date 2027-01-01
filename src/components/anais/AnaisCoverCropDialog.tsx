import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { AnaisSpineFace } from './AnaisSpineFace';
import {
  clampCropOffset,
  computeCoverBaseScale,
  exportCroppedA4Cover,
  sampleSpinePaletteFromCrop,
} from '../../lib/anaisCoverCrop';
import type { AnaisDisplayMeta } from '../../lib/anaisSpine';
import type { AnaisSpinePalette } from '../../types/domain';

interface AnaisCoverCropDialogProps {
  open: boolean;
  file: File | null;
  meta: AnaisDisplayMeta;
  fallbackPalette: AnaisSpinePalette;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (result: { file: File; palette: AnaisSpinePalette }) => Promise<void> | void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

/**
 * Mini editor modal (sem `backdrop-filter: blur`) para recortar a capa dos Anais em proporção A4 (210:297),
 * com arraste por mouse/toque, zoom por roda/pinça/controle deslizante e prévia dinâmica da lombada.
 */
export function AnaisCoverCropDialog({
  open,
  file,
  meta,
  fallbackPalette,
  busy = false,
  onCancel,
  onConfirm,
}: AnaisCoverCropDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const titleId = useId();
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number; offsetX: number; offsetY: number } | null>(null);
  const paletteTimerRef = useRef<number | null>(null);

  const [imageUrl, setImageUrl] = useState('');
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  const [frameSize, setFrameSize] = useState({ width: 252, height: 356 });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [livePalette, setLivePalette] = useState<AnaisSpinePalette>(fallbackPalette);
  const [processing, setProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setLivePalette(fallbackPalette);
  }, [fallbackPalette]);

  // Cria e revoga object URL do arquivo selecionado para edição local sem risco de CORS.
  useEffect(() => {
    if (!open || !file) {
      setImageUrl('');
      setNaturalSize({ width: 0, height: 0 });
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      setErrorMsg('');
      return undefined;
    }

    const url = URL.createObjectURL(file);
    setImageUrl(url);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setErrorMsg('');
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file, open]);

  const measureFrame = useCallback(() => {
    const el = frameRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    if (width > 0 && height > 0) {
      setFrameSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    }
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
      measureFrame();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [measureFrame, open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    measureFrame();
    const el = frameRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measureFrame);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measureFrame, open]);

  const baseScale = computeCoverBaseScale(
    naturalSize.width,
    naturalSize.height,
    frameSize.width,
    frameSize.height,
  );
  const activeScale = baseScale * zoom;

  const schedulePaletteUpdate = useCallback(
    (nextZoom: number, nextOffset: { x: number; y: number }) => {
      if (paletteTimerRef.current !== null) {
        window.clearTimeout(paletteTimerRef.current);
      }
      paletteTimerRef.current = window.setTimeout(() => {
        const img = imgRef.current;
        if (!img || naturalSize.width === 0 || naturalSize.height === 0) return;
        try {
          const palette = sampleSpinePaletteFromCrop(
            img,
            naturalSize.width,
            naturalSize.height,
            frameSize.width,
            frameSize.height,
            nextZoom,
            nextOffset.x,
            nextOffset.y,
            fallbackPalette,
          );
          setLivePalette(palette);
        } catch {
          setLivePalette(fallbackPalette);
        }
      }, 120);
    },
    [fallbackPalette, frameSize.height, frameSize.width, naturalSize.height, naturalSize.width],
  );

  useEffect(
    () => () => {
      if (paletteTimerRef.current !== null) {
        window.clearTimeout(paletteTimerRef.current);
      }
    },
    [],
  );

  const applyZoom = useCallback(
    (rawZoom: number) => {
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, rawZoom));
      const nextScale = baseScale * nextZoom;
      setZoom(nextZoom);
      setOffset((prev) => {
        const clamped = clampCropOffset(
          prev.x,
          prev.y,
          naturalSize.width,
          naturalSize.height,
          nextScale,
          frameSize.width,
          frameSize.height,
        );
        schedulePaletteUpdate(nextZoom, clamped);
        return clamped;
      });
    },
    [baseScale, frameSize.height, frameSize.width, naturalSize.height, naturalSize.width, schedulePaletteUpdate],
  );

  const handleReset = () => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    schedulePaletteUpdate(1, { x: 0, y: 0 });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (naturalSize.width === 0 || busy || processing) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = { dist: Math.hypot(b.x - a.x, b.y - a.y) || 1, zoom };
      dragRef.current = null;
      setIsDragging(true);
      return;
    }

    if (pointersRef.current.size === 1) {
      dragRef.current = { x: e.clientX, y: e.clientY, offsetX: offset.x, offsetY: offset.y };
      setIsDragging(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      applyZoom(pinchRef.current.zoom * (dist / pinchRef.current.dist));
      return;
    }

    if (dragRef.current) {
      const dx = e.clientX - dragRef.current.x;
      const dy = e.clientY - dragRef.current.y;
      const clamped = clampCropOffset(
        dragRef.current.offsetX + dx,
        dragRef.current.offsetY + dy,
        naturalSize.width,
        naturalSize.height,
        activeScale,
        frameSize.width,
        frameSize.height,
      );
      setOffset(clamped);
      schedulePaletteUpdate(zoom, clamped);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      dragRef.current = null;
      setIsDragging(false);
    } else if (pointersRef.current.size === 1) {
      const [remaining] = [...pointersRef.current.values()];
      dragRef.current = { x: remaining.x, y: remaining.y, offsetX: offset.x, offsetY: offset.y };
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (naturalSize.width === 0) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 0.12 : -0.12;
    applyZoom(zoom + factor);
  };

  const handleApply = async () => {
    const img = imgRef.current;
    if (!img || !file || naturalSize.width === 0 || processing || busy) return;
    setProcessing(true);
    setErrorMsg('');
    try {
      const result = await exportCroppedA4Cover(
        img,
        naturalSize.width,
        naturalSize.height,
        frameSize.width,
        frameSize.height,
        zoom,
        offset.x,
        offset.y,
        file.name,
        fallbackPalette,
      );
      await onConfirm(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Não foi possível recortar a capa.');
    } finally {
      setProcessing(false);
    }
  };

  const isWorking = busy || processing;

  return (
    <dialog
      ref={dialogRef}
      className="anais-dialog anais-crop-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!isWorking) onCancel();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && !isWorking) onCancel();
      }}
    >
      <div className="anais-dialog-surface anais-crop-surface">
        <header className="anais-crop-header">
          <div>
            <h2 id={titleId}>Recortar capa (A4 · 210 × 297)</h2>
            <p className="text-muted">Arraste e ajuste o zoom para enquadrar a capa. A lombada é atualizada com as cores da área visível.</p>
          </div>
          <button
            type="button"
            className="m3-icon-btn"
            aria-label="Cancelar recorte"
            disabled={isWorking}
            onClick={onCancel}
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="anais-crop-workspace">
          <div className="anais-crop-stage">
            <div
              ref={frameRef}
              className={`anais-crop-frame ${isDragging ? 'is-dragging' : ''}`}
              role="application"
              aria-label="Área de recorte em proporção A4"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onWheel={handleWheel}
            >
              {imageUrl && (
                <img
                  ref={imgRef}
                  src={imageUrl}
                  alt="Imagem selecionada para recorte A4"
                  className="anais-crop-img"
                  draggable={false}
                  style={
                    naturalSize.width > 0
                      ? {
                          width: `${naturalSize.width * activeScale}px`,
                          height: `${naturalSize.height * activeScale}px`,
                          transform: `translate(-50%, -50%) translate3d(${offset.x.toFixed(1)}px, ${offset.y.toFixed(1)}px, 0)`,
                        }
                      : { opacity: 0 }
                  }
                  onLoad={(e) => {
                    const el = e.currentTarget;
                    const natW = el.naturalWidth || 1;
                    const natH = el.naturalHeight || 1;
                    setNaturalSize({ width: natW, height: natH });
                    try {
                      const next = sampleSpinePaletteFromCrop(
                        el,
                        natW,
                        natH,
                        frameSize.width,
                        frameSize.height,
                        1,
                        0,
                        0,
                        fallbackPalette,
                      );
                      setLivePalette(next);
                    } catch {
                      setLivePalette(fallbackPalette);
                    }
                  }}
                />
              )}
              <span className="anais-crop-grid" aria-hidden="true" />
              <span className="anais-crop-ratio-tag" aria-hidden="true">A4</span>
            </div>

            <div className="anais-crop-controls">
              <button
                type="button"
                className="m3-icon-btn"
                aria-label="Diminuir zoom"
                disabled={isWorking || zoom <= MIN_ZOOM}
                onClick={() => applyZoom(zoom - 0.15)}
              >
                <Icon name="zoom_out" size={20} />
              </button>
              <input
                type="range"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.01}
                value={zoom}
                aria-label="Zoom do recorte"
                className="anais-crop-slider"
                disabled={isWorking}
                onChange={(e) => applyZoom(Number(e.target.value))}
              />
              <button
                type="button"
                className="m3-icon-btn"
                aria-label="Aumentar zoom"
                disabled={isWorking || zoom >= MAX_ZOOM}
                onClick={() => applyZoom(zoom + 0.15)}
              >
                <Icon name="zoom_in" size={20} />
              </button>
              <button
                type="button"
                className="m3-btn m3-btn--text"
                disabled={isWorking}
                onClick={handleReset}
              >
                Centralizar
              </button>
            </div>
          </div>

          <div className="anais-crop-aside">
            <span className="anais-crop-aside-label">Prévia da lombada</span>
            <div className="anais-spine-preview-box anais-spine-preview-box--tall">
              <AnaisSpineFace meta={meta} palette={livePalette} />
            </div>
          </div>
        </div>

        {errorMsg && (
          <p className="anais-crop-error" role="alert">
            {errorMsg}
          </p>
        )}

        <footer className="anais-crop-footer">
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            disabled={isWorking}
            onClick={onCancel}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="m3-btn m3-btn--blue"
            disabled={isWorking || naturalSize.width === 0}
            onClick={() => void handleApply()}
          >
            <Icon name={isWorking ? 'progress_activity' : 'crop'} size={18} className={isWorking ? 'anais-spin' : ''} />
            <span>{isWorking ? 'Enviando capa...' : 'Aplicar recorte A4'}</span>
          </button>
        </footer>
      </div>
    </dialog>
  );
}
