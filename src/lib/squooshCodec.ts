export type SquooshOutputFormat = 'webp' | 'jpeg' | 'png';

export interface SquooshEncodeOptions {
  format: SquooshOutputFormat;
  /** Qualidade 1..100 para MozJPEG / WebP (padrão 82). */
  quality?: number;
  /** Nível de otimização 1..6 para OxiPNG (padrão 2 — bom equilíbrio entre velocidade e taxa). */
  pngLevel?: number;
}

export interface SquooshOptimizeFileOptions {
  /** Maior lado permitido em pixels (padrão 1920). */
  maxEdge?: number;
  /** Qualidade 1..100 para WebP / MozJPEG (padrão 82). */
  quality?: number;
  /** Forçar conversão de JPEG/PNG para WebP (padrão false: preserva o formato de origem). */
  preferWebp?: boolean;
  /** Nível de otimização OxiPNG 1..6 (padrão 2). */
  pngLevel?: number;
}

export interface SquooshOptimizeFileResult {
  file: File;
  blob: Blob;
  mimeType: string;
  width: number;
  height: number;
  originalBytes: number;
  compressedBytes: number;
  codec: 'mozjpeg' | 'webp' | 'oxipng' | 'canvas' | 'original';
}

const MIME_BY_FORMAT: Record<SquooshOutputFormat, string> = {
  webp: 'image/webp',
  jpeg: 'image/jpeg',
  png: 'image/png',
};

const EXT_BY_FORMAT: Record<SquooshOutputFormat, string> = {
  webp: 'webp',
  jpeg: 'jpg',
  png: 'png',
};

function arrayBufferToDataUrl(buffer: ArrayBuffer, mimeType: string): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function replaceFileExtension(name: string, ext: string): string {
  const trimmed = name.trim() || 'image';
  if (/\.[^.]+$/.test(trimmed)) {
    return trimmed.replace(/\.[^.]+$/, `.${ext}`);
  }
  return `${trimmed}.${ext}`;
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Falha ao decodificar imagem no navegador.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlobFallback(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => resolve(blob),
        mimeType,
        mimeType === 'image/png' ? undefined : Math.max(0.1, Math.min(1, quality / 100)),
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * Codifica um `ImageData` usando os codecs WebAssembly do Squoosh (`@jsquash/webp`, `@jsquash/jpeg`, `@jsquash/oxipng`),
 * carregados sob demanda apenas quando o usuário envia ou recorta uma imagem.
 */
export async function encodeImageDataWithSquoosh(
  imageData: ImageData,
  options: SquooshEncodeOptions,
): Promise<{ buffer: ArrayBuffer; mimeType: string; codec: 'mozjpeg' | 'webp' | 'oxipng' }> {
  const quality = Math.max(1, Math.min(100, Math.round(options.quality ?? 82)));
  const pngLevel = Math.max(1, Math.min(6, Math.round(options.pngLevel ?? 2)));

  if (options.format === 'webp') {
    const { default: encodeWebp } = await import('@jsquash/webp/encode');
    const buffer = await encodeWebp(imageData, { quality });
    return { buffer, mimeType: MIME_BY_FORMAT.webp, codec: 'webp' };
  }

  if (options.format === 'jpeg') {
    const { default: encodeJpeg } = await import('@jsquash/jpeg/encode');
    const buffer = await encodeJpeg(imageData, { quality });
    return { buffer, mimeType: MIME_BY_FORMAT.jpeg, codec: 'mozjpeg' };
  }

  const { default: optimisePng } = await import('@jsquash/oxipng/optimise');
  const buffer = await optimisePng(imageData, { level: pngLevel, optimiseAlpha: true });
  return { buffer, mimeType: MIME_BY_FORMAT.png, codec: 'oxipng' };
}

/**
 * Codifica o conteúdo de um `<canvas>` via Squoosh WASM e retorna um Data URL base64.
 * Retorna `null` caso o codec WASM não esteja disponível no ambiente atual (permitindo fallback nativo).
 */
export async function encodeCanvasWithSquoosh(
  canvas: HTMLCanvasElement,
  options: SquooshEncodeOptions,
): Promise<{ dataUrl: string; byteLength: number; mimeType: string; codec: 'mozjpeg' | 'webp' | 'oxipng' } | null> {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) return null;

  try {
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const encoded = await encodeImageDataWithSquoosh(imageData, options);
    return {
      dataUrl: arrayBufferToDataUrl(encoded.buffer, encoded.mimeType),
      byteLength: encoded.buffer.byteLength,
      mimeType: encoded.mimeType,
      codec: encoded.codec,
    };
  } catch {
    return null;
  }
}

/**
 * Otimiza um `File` de imagem no navegador usando codecs do Squoosh (MozJPEG, libwebp ou OxiPNG).
 * - Ignora GIFs animados e SVGs.
 * - Preserva transparência em PNGs (via OxiPNG) salvo se `preferWebp` for `true`.
 * - Nunca substitui o arquivo por uma versão maior se não houve redimensionamento.
 */
export async function optimizeImageFileWithSquoosh(
  file: File,
  options: SquooshOptimizeFileOptions = {},
): Promise<SquooshOptimizeFileResult> {
  const originalMime = (file.type || '').toLowerCase();
  const originalBytes = file.size;

  const isSkipType =
    originalMime === 'image/gif' ||
    originalMime === 'image/svg+xml' ||
    originalMime === 'image/avif' ||
    /\.(gif|svg|avif)$/i.test(file.name);

  if (isSkipType || typeof document === 'undefined') {
    return {
      file,
      blob: file,
      mimeType: originalMime || 'application/octet-stream',
      width: 0,
      height: 0,
      originalBytes,
      compressedBytes: originalBytes,
      codec: 'original',
    };
  }

  let img: HTMLImageElement;
  try {
    img = await loadImageFromFile(file);
  } catch {
    return {
      file,
      blob: file,
      mimeType: originalMime || 'image/jpeg',
      width: 0,
      height: 0,
      originalBytes,
      compressedBytes: originalBytes,
      codec: 'original',
    };
  }

  const naturalW = img.naturalWidth || 0;
  const naturalH = img.naturalHeight || 0;
  const maxEdge = options.maxEdge ?? 1920;
  const quality = Math.max(1, Math.min(100, Math.round(options.quality ?? 82)));
  const scale = Math.min(1, maxEdge / Math.max(naturalW || 1, naturalH || 1));
  const resized = scale < 1;
  const targetW = Math.max(1, Math.round(naturalW * scale));
  const targetH = Math.max(1, Math.round(naturalH * scale));

  const targetFormat: SquooshOutputFormat = options.preferWebp
    ? 'webp'
    : originalMime === 'image/webp' || /\.webp$/i.test(file.name)
      ? 'webp'
      : originalMime === 'image/png' || /\.png$/i.test(file.name)
        ? 'png'
        : 'jpeg';

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return {
      file,
      blob: file,
      mimeType: originalMime || 'image/jpeg',
      width: naturalW,
      height: naturalH,
      originalBytes,
      compressedBytes: originalBytes,
      codec: 'original',
    };
  }

  if (targetFormat === 'jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let outBlob: Blob | null = null;
  let codec: SquooshOptimizeFileResult['codec'] = 'original';
  const outMime = MIME_BY_FORMAT[targetFormat];

  try {
    const imageData = ctx.getImageData(0, 0, targetW, targetH);
    const encoded = await encodeImageDataWithSquoosh(imageData, {
      format: targetFormat,
      quality,
      pngLevel: options.pngLevel ?? 2,
    });
    outBlob = new Blob([encoded.buffer], { type: encoded.mimeType });
    codec = encoded.codec;
  } catch {
    outBlob = await canvasToBlobFallback(canvas, outMime, quality);
    if (outBlob) codec = 'canvas';
  }

  if (!outBlob || (!resized && outBlob.size >= originalBytes)) {
    return {
      file,
      blob: file,
      mimeType: originalMime || outMime,
      width: naturalW,
      height: naturalH,
      originalBytes,
      compressedBytes: originalBytes,
      codec: 'original',
    };
  }

  const nextName = replaceFileExtension(file.name, EXT_BY_FORMAT[targetFormat]);
  const outFile = new File([outBlob], nextName, { type: outMime, lastModified: Date.now() });
  return {
    file: outFile,
    blob: outBlob,
    mimeType: outMime,
    width: targetW,
    height: targetH,
    originalBytes,
    compressedBytes: outBlob.size,
    codec,
  };
}
