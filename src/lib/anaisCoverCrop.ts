import type { AnaisSpinePalette } from '../types/domain';
import { extractSpineColorsFromPixels } from './anaisSpine';

/** Proporção oficial ISO 216 A4 retrato (210 mm × 297 mm). */
export const ANAIS_COVER_ASPECT = 210 / 297;
export const ANAIS_OUTPUT_WIDTH = 1050;
export const ANAIS_OUTPUT_HEIGHT = 1485;

export interface CropSourceRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Calcula a escala mínima para preencher integralmente o quadro A4 sem faixas vazias.
 */
export function computeCoverBaseScale(
  naturalWidth: number,
  naturalHeight: number,
  cropWidth: number,
  cropHeight: number,
): number {
  if (naturalWidth <= 0 || naturalHeight <= 0 || cropWidth <= 0 || cropHeight <= 0) {
    return 1;
  }
  return Math.max(cropWidth / naturalWidth, cropHeight / naturalHeight);
}

/**
 * Mantém o deslocamento (em pixels da prévia) dentro dos limites da imagem escalada,
 * impedindo que as bordas saiam do recorte A4.
 */
export function clampCropOffset(
  offsetX: number,
  offsetY: number,
  naturalWidth: number,
  naturalHeight: number,
  scale: number,
  cropWidth: number,
  cropHeight: number,
): { x: number; y: number } {
  const maxX = Math.max(0, (naturalWidth * scale - cropWidth) / 2);
  const maxY = Math.max(0, (naturalHeight * scale - cropHeight) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, offsetX)),
    y: Math.max(-maxY, Math.min(maxY, offsetY)),
  };
}

/**
 * Converte o estado de zoom e deslocamento do editor para o retângulo exato em pixels
 * da imagem original que será recortado na proporção A4.
 */
export function computeSourceCropRect(
  naturalWidth: number,
  naturalHeight: number,
  cropWidth: number,
  cropHeight: number,
  zoom: number,
  offsetX: number,
  offsetY: number,
): CropSourceRect {
  const safeZoom = Math.max(1, zoom);
  const baseScale = computeCoverBaseScale(naturalWidth, naturalHeight, cropWidth, cropHeight);
  const scale = baseScale * safeZoom;
  const clamped = clampCropOffset(offsetX, offsetY, naturalWidth, naturalHeight, scale, cropWidth, cropHeight);

  const sw = Math.min(naturalWidth, cropWidth / scale);
  const sh = Math.min(naturalHeight, cropHeight / scale);
  const sx = Math.max(0, Math.min(naturalWidth - sw, naturalWidth / 2 - sw / 2 - clamped.x / scale));
  const sy = Math.max(0, Math.min(naturalHeight - sh, naturalHeight / 2 - sh / 2 - clamped.y / scale));

  return { sx, sy, sw, sh };
}

/**
 * Extrai a paleta da lombada diretamente da região visível no recorte A4.
 */
export function sampleSpinePaletteFromCrop(
  img: HTMLImageElement,
  naturalWidth: number,
  naturalHeight: number,
  cropWidth: number,
  cropHeight: number,
  zoom: number,
  offsetX: number,
  offsetY: number,
  fallback: AnaisSpinePalette,
): AnaisSpinePalette {
  const rect = computeSourceCropRect(naturalWidth, naturalHeight, cropWidth, cropHeight, zoom, offsetX, offsetY);
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 90;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallback;
  ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return extractSpineColorsFromPixels(data, canvas.width, canvas.height, fallback);
}

/**
 * Renderiza o recorte final em proporção exata A4 (210:297) e devolve o arquivo pronto
 * para upload junto com a paleta dinâmica extraída da área recortada.
 */
export async function exportCroppedA4Cover(
  img: HTMLImageElement,
  naturalWidth: number,
  naturalHeight: number,
  cropWidth: number,
  cropHeight: number,
  zoom: number,
  offsetX: number,
  offsetY: number,
  originalName: string,
  fallbackPalette: AnaisSpinePalette,
): Promise<{ file: File; palette: AnaisSpinePalette }> {
  const rect = computeSourceCropRect(naturalWidth, naturalHeight, cropWidth, cropHeight, zoom, offsetX, offsetY);

  // Evita ampliar artificialmente imagens pequenas mantendo exatamente a proporção 210:297.
  const outWidth = Math.max(420, Math.min(ANAIS_OUTPUT_WIDTH, Math.round(rect.sw)));
  const outHeight = Math.round(outWidth / ANAIS_COVER_ASPECT);

  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível inicializar o editor de recorte.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, outWidth, outHeight);

  const palette = sampleSpinePaletteFromCrop(
    img,
    naturalWidth,
    naturalHeight,
    cropWidth,
    cropHeight,
    zoom,
    offsetX,
    offsetY,
    fallbackPalette,
  );

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('Falha ao gerar imagem recortada.'));
      },
      'image/jpeg',
      0.92,
    );
  });

  const baseName = originalName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48) || 'capa-anais';
  const file = new File([blob], `${baseName}-a4.jpg`, { type: 'image/jpeg' });
  return { file, palette };
}
