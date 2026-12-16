import React, { useId, useRef, useState } from 'react';
import { Icon } from '../Icon';
import {
  processSignatureImageToTransparentPng,
  trimTransparentCanvas,
} from '../../lib/signatureImageUtils';

interface SignatureInputFieldProps {
  memberName: string;
  memberCargo: string;
  value: string;
  onChange: (nextDataUrl: string) => void;
}

export function SignatureInputField({
  memberName,
  memberCargo,
  value,
  onChange,
}: SignatureInputFieldProps) {
  const fileInputId = useId();
  const [mode, setMode] = useState<'upload' | 'draw'>('upload');
  const [processing, setProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [hasStroke, setHasStroke] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setErrorMsg('Selecione um arquivo de imagem (PNG, JPG ou WebP).');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setErrorMsg('A imagem da assinatura deve ter no máximo 8 MB.');
      return;
    }

    setProcessing(true);
    setErrorMsg('');
    try {
      const cleanedDataUrl = await processSignatureImageToTransparentPng(file, {
        removeWhiteBackground: true,
      });
      onChange(cleanedDataUrl);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao processar imagem da assinatura.');
    } finally {
      setProcessing(false);
    }
  };

  const resolveCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastPointRef.current = resolveCanvasCoords(e);
    const ctx = canvas.getContext('2d');
    if (ctx && lastPointRef.current) {
      ctx.fillStyle = '#111827';
      ctx.beginPath();
      ctx.arc(lastPointRef.current.x, lastPointRef.current.y, 1.35, 0, Math.PI * 2);
      ctx.fill();
      setHasStroke(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !canvasRef.current || !lastPointRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const nextPt = resolveCanvasCoords(e);
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(nextPt.x, nextPt.y);
    ctx.stroke();
    lastPointRef.current = nextPt;
    setHasStroke(true);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    if (canvasRef.current?.hasPointerCapture(e.pointerId)) {
      canvasRef.current.releasePointerCapture(e.pointerId);
    }
  };

  const clearPad = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  };

  const applyPadSignature = () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasStroke) return;
    const trimmed = trimTransparentCanvas(canvas, 8);
    onChange(trimmed.toDataURL('image/png'));
  };

  return (
    <div
      className="m3-card m3-card--tonal"
      style={{ padding: '1rem 1.1rem', display: 'grid', gap: '0.85rem' }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.65rem',
        }}
      >
        <div style={{ display: 'grid', gap: '0.15rem' }}>
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.94rem' }}>
            <Icon name="draw" size={18} />
            <span>Assinatura para Atas Oficiais (ABNT)</span>
          </strong>
          <span className="text-muted" style={{ fontSize: '0.8rem' }}>
            Armazenada com acesso restrito à diretoria e anexada automaticamente ao PDF quando o membro estiver presente.
          </span>
        </div>

        <nav
          className="minutes-segmented-tabs"
          role="tablist"
          aria-label="Modo de captura da assinatura"
          data-second={mode === 'draw' ? 'true' : 'false'}
        >
          <div className="minutes-segmented-indicator" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            className="minutes-segmented-btn"
            aria-selected={mode === 'upload'}
            onClick={() => setMode('upload')}
          >
            <Icon name="upload_file" size={16} />
            <span>Enviar Imagem</span>
          </button>
          <button
            type="button"
            role="tab"
            className="minutes-segmented-btn"
            aria-selected={mode === 'draw'}
            onClick={() => setMode('draw')}
          >
            <Icon name="gesture" size={16} />
            <span>Assinar na Tela</span>
          </button>
        </nav>
      </div>

      {mode === 'upload' ? (
        <div className="minutes-tab-panel" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.65rem' }}>
          <input
            id={fileInputId}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={handleFileChange}
            style={{ display: 'none' }}
          />
          <label htmlFor={fileInputId} className="minutes-btn-blue-25d" style={{ minBlockSize: '40px', paddingInline: '1.05rem' }}>
            <Icon name="cloud_upload" size={18} />
            <span>{processing ? 'Limpando fundo...' : 'Selecionar imagem da assinatura'}</span>
          </label>
          <span className="text-muted" style={{ fontSize: '0.8rem' }}>
            PNG transparente ou foto em papel branco (o fundo claro é removido automaticamente).
          </span>
        </div>
      ) : (
        <div className="minutes-tab-panel" style={{ display: 'grid', gap: '0.6rem', justifyItems: 'start' }}>
          <canvas
            ref={canvasRef}
            width={560}
            height={180}
            className="signature-draw-canvas"
            aria-label="Quadro para desenhar assinatura"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <button
              type="button"
              className="minutes-btn-blue-25d"
              style={{ minBlockSize: '38px', paddingInline: '0.95rem' }}
              disabled={!hasStroke}
              onClick={applyPadSignature}
            >
              <Icon name="check" size={17} />
              <span>Usar assinatura desenhada</span>
            </button>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              style={{ minBlockSize: '38px', paddingInline: '0.9rem' }}
              onClick={clearPad}
            >
              <Icon name="ink_eraser" size={17} />
              <span>Limpar quadro</span>
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <span style={{ color: 'var(--md-sys-color-error)', fontSize: '0.82rem', fontWeight: 600 }}>
          {errorMsg}
        </span>
      )}

      {value && (
        <div style={{ display: 'grid', gap: '0.5rem' }}>
          <div className="signature-preview-paper">
            <img
              src={value}
              alt={`Prévia da assinatura de ${memberName || 'integrante'}`}
              style={{
                maxInlineSize: '14rem',
                maxBlockSize: '3.6rem',
                objectFit: 'contain',
                marginBlockEnd: '-0.2rem',
              }}
            />
            <div className="signature-line-rule">
              <strong style={{ display: 'block', fontSize: '0.86rem' }}>
                {memberName.trim() || 'Nome do(a) Integrante'}
              </strong>
              <span style={{ fontSize: '0.78rem' }}>{memberCargo}</span>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <span className="m3-badge m3-badge--success">
              <Icon name="verified" size={15} />
              Assinatura pronta para anexação em PDF
            </span>
            <button
              type="button"
              className="m3-btn m3-btn--text"
              style={{ color: 'var(--md-sys-color-error)', minBlockSize: '34px' }}
              onClick={() => onChange('')}
            >
              <Icon name="delete" size={16} />
              <span>Remover assinatura</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
