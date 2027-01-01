import { persistPublicImageDataUrl } from './storageUpload';

/**
 * Remove automaticamente fundos sólidos ou gradientes suaves de estúdio via Canvas
 * (flood-fill a partir das bordas com suavização anti-aliasing), gerando um PNG
 * transparente para uso nos cards de estúdio, no arco até a sacola e persistência
 * em `public/products/<productId>/isolated/` no Firebase Storage.
 */

const cutoutCache = new Map<string, string>();
const inflightCache = new Map<string, Promise<string>>();

export interface RgbSample {
  r: number;
  g: number;
  b: number;
}

export function detectUniformBorderColor(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): RgbSample | null {
  if (width <= 0 || height <= 0) return null;

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  const samplePixel = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    if (pixels[idx + 3] < 200) return;
    sumR += pixels[idx];
    sumG += pixels[idx + 1];
    sumB += pixels[idx + 2];
    count += 1;
  };

  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));
  for (let x = 0; x < width; x += stepX) {
    samplePixel(x, 0);
    samplePixel(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    samplePixel(0, y);
    samplePixel(width - 1, y);
  }

  if (count === 0) return null;
  const mean: RgbSample = {
    r: sumR / count,
    g: sumG / count,
    b: sumB / count,
  };

  // Tolera tanto fundo sólido quanto gradientes suaves de estúdio (ex.: marfim -> areia)
  let closeCount = 0;
  const check = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    if (pixels[idx + 3] < 200) return;
    const dist = Math.hypot(pixels[idx] - mean.r, pixels[idx + 1] - mean.g, pixels[idx + 2] - mean.b);
    if (dist <= 52) closeCount += 1;
  };
  for (let x = 0; x < width; x += stepX) {
    check(x, 0);
    check(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    check(0, y);
    check(width - 1, y);
  }

  if (closeCount / count < 0.76) return null;
  return mean;
}

export function cutoutSolidBorderPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  bg: RgbSample,
  tolerance = 42,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels);
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const distToBg = (o: number): number =>
    Math.hypot(out[o] - bg.r, out[o + 1] - bg.g, out[o + 2] - bg.b);

  const enqueue = (x: number, y: number, prevOffset = -1) => {
    const pIdx = y * width + x;
    if (visited[pIdx]) return;
    const o = pIdx * 4;
    if (out[o + 3] === 0) {
      visited[pIdx] = 1;
      queue[tail++] = pIdx;
      return;
    }
    const globalDist = distToBg(o);
    if (globalDist > tolerance + 16) return;
    if (prevOffset >= 0 && globalDist > tolerance) {
      const stepDist = Math.hypot(
        out[o] - out[prevOffset],
        out[o + 1] - out[prevOffset + 1],
        out[o + 2] - out[prevOffset + 2],
      );
      if (stepDist > 12) return;
    }
    visited[pIdx] = 1;
    queue[tail++] = pIdx;
  };

  for (let x = 0; x < width; x += 1) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  while (head < tail) {
    const curr = queue[head++];
    const x = curr % width;
    const y = (curr - x) / width;
    const o = curr * 4;
    out[o + 3] = 0;

    if (x > 0) enqueue(x - 1, y, o);
    if (x + 1 < width) enqueue(x + 1, y, o);
    if (y > 0) enqueue(x, y - 1, o);
    if (y + 1 < height) enqueue(x, y + 1, o);
  }

  // Suavização anti-aliasing nas bordas adjacentes ao fundo removido
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const pIdx = y * width + x;
      if (visited[pIdx]) continue;
      if (
        visited[pIdx - 1] ||
        visited[pIdx + 1] ||
        visited[pIdx - width] ||
        visited[pIdx + width]
      ) {
        const o = pIdx * 4;
        const dist = distToBg(o);
        if (dist < tolerance + 28) {
          const factor = Math.max(0.15, Math.min(1, (dist - tolerance * 0.4) / (tolerance + 28)));
          out[o + 3] = Math.round(out[o + 3] * factor);
        }
      }
    }
  }

  return out;
}

function measureTransparentRatio(pixels: Uint8ClampedArray): number {
  let transparent = 0;
  let total = 0;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] < 40) transparent += 1;
    total += 1;
  }
  return total > 0 ? transparent / total : 0;
}

function cropAndPadSquareCanvas(srcCanvas: HTMLCanvasElement, pixels: Uint8ClampedArray, size = 640): HTMLCanvasElement {
  const { width, height } = srcCanvas;
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) return srcCanvas;

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const side = Math.max(1, Math.round(Math.max(cw, ch) * 1.12));
  const targetEdge = Math.min(size, side);

  const out = document.createElement('canvas');
  out.width = targetEdge;
  out.height = targetEdge;
  const ctx = out.getContext('2d');
  if (!ctx) return srcCanvas;

  const scale = targetEdge / side;
  const dw = cw * scale;
  const dh = ch * scale;
  ctx.drawImage(srcCanvas, minX, minY, cw, ch, (targetEdge - dw) / 2, (targetEdge - dh) / 2, dw, dh);
  return out;
}

/**
 * Converte uma foto de estúdio em PNG transparente recortado (data URL).
 * Retorna `null` se não houver fundo uniforme/gradiente seguro ou se CORS bloquear leitura de pixels.
 */
export async function generateIsolatedProductPngDataUrl(
  sourceUrl: string,
  maxEdge = 640,
): Promise<string | null> {
  if (!sourceUrl || typeof document === 'undefined') return null;

  return new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round((img.naturalWidth || maxEdge) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || maxEdge) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);

        // Se já for um PNG com transparência significativa, apenas padroniza recorte
        if (measureTransparentRatio(imageData.data) >= 0.08) {
          const cropped = cropAndPadSquareCanvas(canvas, imageData.data, maxEdge);
          resolve(cropped.toDataURL('image/png'));
          return;
        }

        const bg = detectUniformBorderColor(imageData.data, w, h);
        if (!bg) {
          resolve(null);
          return;
        }

        const cutPixels = cutoutSolidBorderPixels(imageData.data, w, h, bg);
        const transRatio = measureTransparentRatio(cutPixels);
        if (transRatio < 0.05 || transRatio > 0.96) {
          resolve(null);
          return;
        }

        ctx.putImageData(new ImageData(new Uint8ClampedArray(cutPixels), w, h), 0, 0);
        const cropped = cropAndPadSquareCanvas(canvas, cutPixels, maxEdge);
        resolve(cropped.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = sourceUrl;
  });
}

/**
 * Gera o PNG isolado sem fundo e faz upload permanente em `public/products/<productId>/isolated/`
 * no Firebase Storage (ou retorna o data URL no modo demonstração local).
 */
export async function generateAndPersistIsolatedProductPng(
  sourceUrl: string,
  productId: string,
): Promise<string | null> {
  if (!sourceUrl) return null;
  if (sourceUrl.startsWith('/products/isolated/')) return sourceUrl;

  const pngDataUrl = await generateIsolatedProductPngDataUrl(sourceUrl, 640);
  if (!pngDataUrl) return null;

  return persistPublicImageDataUrl(pngDataUrl, `products/${productId}`, 'isolated');
}

export async function getOrCreateIsolatedProductPng(sourceUrl: string): Promise<string> {
  if (!sourceUrl || typeof document === 'undefined') return sourceUrl;
  if (sourceUrl.startsWith('/products/isolated/')) return sourceUrl;

  const cached = cutoutCache.get(sourceUrl);
  if (cached) return cached;

  const inflight = inflightCache.get(sourceUrl);
  if (inflight) return inflight;

  const promise = generateIsolatedProductPngDataUrl(sourceUrl, 320)
    .then((pngUrl) => {
      const resolved = pngUrl || sourceUrl;
      cutoutCache.set(sourceUrl, resolved);
      return resolved;
    })
    .finally(() => {
      inflightCache.delete(sourceUrl);
    });

  inflightCache.set(sourceUrl, promise);
  return promise;
}
