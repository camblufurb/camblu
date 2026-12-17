import { deleteObject, getBytes, getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { API_BASE_URL, getAuthHeaders, isFirebaseConfigured, storage } from './firebase';
import { dataUrlToBlob } from './storageUpload';
import type { GestaoMemberPrivateInfo } from '../types/domain';

const MAX_SIG_WIDTH = 680;
const MAX_SIG_HEIGHT = 260;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Não foi possível ler a imagem da assinatura.'));
    };
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo da assinatura.'));
    reader.readAsDataURL(file);
  });
}

function loadBrowserImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível carregar a imagem da assinatura.'));
    img.src = src;
  });
}

/**
 * Normaliza uma imagem de assinatura enviada (foto em papel branco ou PNG transparente)
 * em um PNG transparente com tinta escura limpo para incorporação acima da linha de assinatura no PDF ABNT.
 */
export async function processSignatureImageToTransparentPng(
  source: File | string,
  options: { removeWhiteBackground?: boolean } = {},
): Promise<string> {
  const removeWhiteBg = options.removeWhiteBackground !== false;
  const rawUrl = typeof source === 'string' ? source : await readFileAsDataUrl(source);
  const img = await loadBrowserImage(rawUrl);

  const srcW = Math.max(1, img.naturalWidth || MAX_SIG_WIDTH);
  const srcH = Math.max(1, img.naturalHeight || MAX_SIG_HEIGHT);
  const scale = Math.min(1, MAX_SIG_WIDTH / srcW, MAX_SIG_HEIGHT / srcH);
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D indisponível para processar a assinatura.');
  }

  ctx.clearRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  if (removeWhiteBg) {
    const imageData = ctx.getImageData(0, 0, targetW, targetH);
    const { data } = imageData;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;

      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;

      if (lum >= 0.89) {
        data[i + 3] = 0;
      } else if (lum >= 0.74) {
        const ratio = (0.89 - lum) / (0.89 - 0.74);
        data[i + 3] = Math.round(a * Math.max(0, Math.min(1, ratio)));
        // Reforça levemente o contraste do traço para manter bordas finas de caneta nítidas na impressão
        data[i] = Math.round(data[i] * 0.55);
        data[i + 1] = Math.round(data[i + 1] * 0.55);
        data[i + 2] = Math.round(data[i + 2] * 0.55);
      } else {
        // Normaliza tinta de caneta azul-escura/preta para nitidez em impressão institucional monocromática
        data[i] = Math.round(data[i] * 0.45);
        data[i + 1] = Math.round(data[i + 1] * 0.45);
        data[i + 2] = Math.round(data[i + 2] * 0.48);
      }
    }

    ctx.putImageData(imageData, 0, 0);
  }

  // Recorta automaticamente as bordas transparentes vazias ao redor do traço da assinatura
  const trimmed = trimTransparentCanvas(canvas, 8);
  return trimmed.toDataURL('image/png');
}

export function trimTransparentCanvas(sourceCanvas: HTMLCanvasElement, padding = 8): HTMLCanvasElement {
  const ctx = sourceCanvas.getContext('2d');
  if (!ctx) return sourceCanvas;
  const { width, height } = sourceCanvas;
  const { data } = ctx.getImageData(0, 0, width, height);

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha > 14) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return sourceCanvas;
  }

  const cropX = Math.max(0, minX - padding);
  const cropY = Math.max(0, minY - padding);
  const cropW = Math.min(width - cropX, maxX - minX + 1 + padding * 2);
  const cropH = Math.min(height - cropY, maxY - minY + 1 + padding * 2);

  const out = document.createElement('canvas');
  out.width = Math.max(1, cropW);
  out.height = Math.max(1, cropH);
  const outCtx = out.getContext('2d');
  if (!outCtx) return sourceCanvas;
  outCtx.drawImage(sourceCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
  return out;
}

/**
 * Armazena a assinatura manuscrita de um membro no Firebase Storage restrito a administradores (`admin/gestao-signatures/...`)
 * para que arquivos brutos de assinatura nunca fiquem legíveis publicamente.
 */
export async function persistAdminSignatureDataUrl(
  urlOrDataUrl: string,
  gestaoId: string,
  memberId: string,
  previousStoragePath?: string,
): Promise<{ signatureUrl: string; signatureStoragePath?: string }> {
  const trimmed = urlOrDataUrl.trim();
  if (!trimmed) {
    if (previousStoragePath && isFirebaseConfigured && storage) {
      await deleteObject(storageRef(storage, previousStoragePath)).catch(() => undefined);
    }
    return { signatureUrl: '' };
  }

  if (!trimmed.startsWith('data:image/')) {
    return { signatureUrl: trimmed, signatureStoragePath: previousStoragePath };
  }

  if (!isFirebaseConfigured || !storage) {
    return { signatureUrl: trimmed };
  }

  const safeGestao = gestaoId.replace(/[^a-zA-Z0-9_-]/g, '') || 'gestao';
  const safeMember = memberId.replace(/[^a-zA-Z0-9_-]/g, '') || 'member';
  const blob = dataUrlToBlob(trimmed);
  const path = `admin/gestao-signatures/${safeGestao}/${safeMember}-${Date.now()}.png`;
  const fileRef = storageRef(storage, path);
  await uploadBytes(fileRef, blob, {
    contentType: 'image/png',
    cacheControl: 'private, max-age=86400',
  });
  const downloadUrl = await getDownloadURL(fileRef);

  if (previousStoragePath && previousStoragePath !== path) {
    void deleteObject(storageRef(storage, previousStoragePath)).catch(() => undefined);
  }

  return {
    signatureUrl: downloadUrl,
    signatureStoragePath: path,
  };
}

function decodePngDataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function isPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function extractGestaoSignatureStoragePath(info: GestaoMemberPrivateInfo): string | null {
  const direct = info.signatureStoragePath?.trim();
  if (direct && direct.startsWith('admin/gestao-signatures/')) {
    return direct;
  }
  const src = info.signatureUrl?.trim() || '';
  const match = src.match(/^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?]+)/i);
  if (!match?.[1]) return null;
  try {
    const decoded = decodeURIComponent(match[1]);
    return decoded.startsWith('admin/gestao-signatures/') ? decoded : null;
  } catch {
    return null;
  }
}

async function fetchSignatureBytesViaApi(
  storagePath: string,
  signatureUrl?: string,
): Promise<Uint8Array | null> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/minutes/signature-bytes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      storagePath,
      ...(signatureUrl ? { signatureUrl } : {}),
    }),
  });
  if (!res.ok) return null;
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('image/')) return null;

  const rawBytes = new Uint8Array(await res.arrayBuffer());
  if (rawBytes.length === 0) return null;
  if (isPngBytes(rawBytes)) return rawBytes;

  const objectUrl = URL.createObjectURL(new Blob([rawBytes], { type: contentType }));
  try {
    const normalizedPngDataUrl = await processSignatureImageToTransparentPng(objectUrl, {
      removeWhiteBackground: false,
    });
    return decodePngDataUrlToBytes(normalizedPngDataUrl);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Carrega os bytes PNG brutos da assinatura de um membro para incorporação via `pdf-lib` no PDF ABNT publicado.
 */
export async function loadMemberSignaturePngBytes(
  info?: GestaoMemberPrivateInfo | null,
): Promise<Uint8Array | null> {
  if (!info) return null;

  try {
    const src = info.signatureUrl?.trim();
    if (src?.startsWith('data:image/png;base64,')) {
      return decodePngDataUrlToBytes(src);
    }

    const gestaoSigPath = extractGestaoSignatureStoragePath(info);
    if (isFirebaseConfigured && gestaoSigPath) {
      const apiBytes = await fetchSignatureBytesViaApi(gestaoSigPath, src).catch(() => null);
      if (apiBytes) return apiBytes;
    }

    if (info.signatureStoragePath && isFirebaseConfigured && storage) {
      const buf = await getBytes(storageRef(storage, info.signatureStoragePath));
      return new Uint8Array(buf);
    }

    if (!src) return null;

    // Converte qualquer data URL ou imagem remota não-PNG em bytes PNG via Canvas
    const normalizedPngDataUrl = await processSignatureImageToTransparentPng(src, {
      removeWhiteBackground: false,
    });
    return decodePngDataUrlToBytes(normalizedPngDataUrl);
  } catch {
    return null;
  }
}

/**
 * Envia o PDF ABNT publicado de uma Ata para `public/atas/<minuteId>/...` no Firebase Storage,
 * ou retorna uma data URL base64 no modo demo local para que `/transparencia` possa abrir/baixar offline.
 */
export async function persistPublishedAtaPdf(
  pdfBytes: Uint8Array,
  minuteId: string,
  fileSlug: string,
  previousStoragePath?: string | null,
): Promise<{ pdfUrl: string; storagePath?: string }> {
  const safeId = minuteId.replace(/[^a-zA-Z0-9_-]/g, '') || 'ata';
  const safeSlug =
    fileSlug
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'ata-camblu';

  if (isFirebaseConfigured && storage) {
    const path = `public/atas/${safeId}/${safeSlug}-${Date.now()}.pdf`;
    const fileRef = storageRef(storage, path);
    const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' });
    await uploadBytes(fileRef, blob, {
      contentType: 'application/pdf',
      contentDisposition: `inline; filename="${safeSlug}.pdf"`,
      cacheControl: 'public, max-age=31536000',
    });
    const pdfUrl = await getDownloadURL(fileRef);

    if (previousStoragePath && previousStoragePath !== path) {
      void deleteObject(storageRef(storage, previousStoragePath)).catch(() => undefined);
    }

    return { pdfUrl, storagePath: path };
  }

  // Fallback do modo demo: data URL base64 compacta do PDF (funciona entre abas em localhost)
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < pdfBytes.length; i += chunkSize) {
    binary += String.fromCharCode(...pdfBytes.subarray(i, i + chunkSize));
  }
  const dataUrl = `data:application/pdf;base64,${btoa(binary)}`;
  return { pdfUrl: dataUrl };
}

export async function deletePublishedAtaPdfFromStorage(storagePath?: string | null): Promise<void> {
  if (!storagePath || !isFirebaseConfigured || !storage) return;
  await deleteObject(storageRef(storage, storagePath)).catch(() => undefined);
}
