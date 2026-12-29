import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { encodeCanvasWithSquoosh } from '../../lib/squooshCodec';

interface ImageCropper1x1Props {
  onCropped: (dataUrl: string) => void;
  /** Resolução quadrada de saída em pixels (padrão 480p = 480x480). */
  outputSize?: number;
}

export function ImageCropper1x1({ onCropped, outputSize = 480 }: ImageCropper1x1Props) {
  const [imgSrc, setImgSrc] = useState<string>('');
  const [zoom, setZoom] = useState(1);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [applied, setApplied] = useState(false);
  const [sizeInfo, setSizeInfo] = useState<string>('');
  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onCroppedRef = useRef(onCropped);
  const encodeSeqRef = useRef(0);
  const encodeTimerRef = useRef<number | null>(null);
  onCroppedRef.current = onCropped;

  const handleFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setApplied(false);
        setImgSrc(reader.result);
        setZoom(1);
        setOffsetX(0);
        setOffsetY(0);
      }
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    if (!imgSrc) return;
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      drawCrop();
    };
    img.src = imgSrc;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imgSrc]);

  const exportCroppedDataUrl = (): string => {
    const canvas = canvasRef.current;
    if (!canvas) return '';
    const webp = canvas.toDataURL('image/webp', 0.78);
    if (webp.startsWith('data:image/webp')) return webp;
    return canvas.toDataURL('image/jpeg', 0.82);
  };

  useEffect(() => {
    return () => {
      if (encodeTimerRef.current !== null) {
        window.clearTimeout(encodeTimerRef.current);
      }
    };
  }, []);

  const scheduleSquooshEncode = () => {
    if (encodeTimerRef.current !== null) {
      window.clearTimeout(encodeTimerRef.current);
    }
    const seq = ++encodeSeqRef.current;
    encodeTimerRef.current = window.setTimeout(async () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const encoded = await encodeCanvasWithSquoosh(canvas, { format: 'webp', quality: 80 });
      if (seq !== encodeSeqRef.current || !encoded) return;
      onCroppedRef.current(encoded.dataUrl);
      setApplied(true);
      setSizeInfo(`WebP · ${Math.max(1, Math.round(encoded.byteLength / 1024))} KB`);
    }, 180);
  };

  const drawCrop = () => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = Math.max(120, Math.min(720, Math.round(outputSize)));
    canvas.width = size;
    canvas.height = size;
    ctx.clearRect(0, 0, size, size);

    const panScale = size / 320;
    const baseScale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
    const drawW = img.naturalWidth * baseScale * zoom;
    const drawH = img.naturalHeight * baseScale * zoom;
    const x = (size - drawW) / 2 + offsetX * panScale;
    const y = (size - drawH) / 2 + offsetY * panScale;
    ctx.drawImage(img, x, y, drawW, drawH);

    const dataUrl = exportCroppedDataUrl();
    if (dataUrl) {
      onCroppedRef.current(dataUrl);
      setApplied(true);
    }
    scheduleSquooshEncode();
  };

  useEffect(() => {
    drawCrop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, offsetX, offsetY]);

  const applyCrop = () => {
    drawCrop();
  };

  return (
    <div className="m3-card m3-card--tonal" style={{ display: 'grid', gap: '0.75rem', padding: '1rem' }}>
      <label className="m3-label-large" htmlFor="crop-upload">
        Foto do Integrante (Cortador 1:1 · comprimida em 480p)
      </label>
      <input
        id="crop-upload"
        type="file"
        accept="image/*"
        onChange={(e) => handleFile(e.target.files?.[0])}
      />

      {imgSrc && (
        <div style={{ display: 'grid', gap: '0.65rem', justifyItems: 'start' }}>
          <canvas
            ref={canvasRef}
            style={{
              inlineSize: '200px',
              blockSize: '200px',
              borderRadius: 'var(--md-sys-shape-corner-lg)',
              border: '2px solid var(--md-sys-color-primary)',
            }}
          />

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', inlineSize: '100%' }}>
            <label style={{ flex: '1 1 8rem', fontSize: '0.82rem' }}>
              Zoom ({zoom.toFixed(2)}x)
              <input
                type="range"
                min={1}
                max={2.6}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                style={{ inlineSize: '100%' }}
              />
            </label>
            <label style={{ flex: '1 1 8rem', fontSize: '0.82rem' }}>
              Posição X
              <input
                type="range"
                min={-150}
                max={150}
                value={offsetX}
                onChange={(e) => setOffsetX(Number(e.target.value))}
                style={{ inlineSize: '100%' }}
              />
            </label>
            <label style={{ flex: '1 1 8rem', fontSize: '0.82rem' }}>
              Posição Y
              <input
                type="range"
                min={-150}
                max={150}
                value={offsetY}
                onChange={(e) => setOffsetY(Number(e.target.value))}
                style={{ inlineSize: '100%' }}
              />
            </label>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.6rem' }}>
            <button type="button" className="m3-btn m3-btn--outlined" onClick={applyCrop}>
              <Icon name="crop" size={18} />
              <span>Reaplicar Recorte 1:1</span>
            </button>
            {applied && (
              <span className="m3-label-small" style={{ color: 'var(--md-sys-color-primary)' }}>
                Recorte aplicado automaticamente{sizeInfo ? ` (${sizeInfo})` : ''}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
