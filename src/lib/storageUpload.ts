import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { isFirebaseConfigured, storage } from './firebase';
import { cryptoRandomToken } from './cryptoRandom';
import { optimizeImageFileWithSquoosh } from './squooshCodec';

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mime = header.match(/data:([^;]+)/)?.[1] || 'image/jpeg';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Envia uma foto redimensionada de referência do campus para o Firebase Storage restrito a administradores (`admin/ai-ref/<fileName>`).
 */
export async function uploadPrivateAiRefDataUrl(fileName: string, dataUrl: string): Promise<string> {
  if (!isFirebaseConfigured || !storage) {
    throw new Error('Firebase Storage não configurado neste ambiente.');
  }
  const cleanName =
    fileName
      .trim()
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || `ref-${Date.now()}`;
  const blob = dataUrlToBlob(dataUrl);
  const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
  const storagePath = `admin/ai-ref/${cleanName}.${ext}`;
  const fileRef = storageRef(storage, storagePath);
  await uploadBytes(fileRef, blob, {
    contentType: blob.type || 'image/jpeg',
    cacheControl: 'private, max-age=86400',
  });
  return storagePath;
}

function readFileAsDataUrlRaw(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Não foi possível ler o arquivo de imagem.'));
      }
    };
    reader.onerror = () => reject(new Error('Falha ao ler arquivo selecionado.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Persiste um ativo `data:image/...` no Firebase Storage (`public/<folder>/<keyPrefix>/...`)
 * quando o Firebase está configurado, evitando acúmulo de base64 bruto nos documentos do Firestore.
 */
export async function persistPublicImageDataUrl(
  urlOrDataUrl: string,
  folder: string,
  keyPrefix: string,
): Promise<string> {
  const trimmed = urlOrDataUrl.trim();
  if (!trimmed || !trimmed.startsWith('data:image/') || trimmed.startsWith('data:image/svg+xml')) {
    return trimmed;
  }

  if (!isFirebaseConfigured || !storage) {
    return trimmed;
  }

  const blob = dataUrlToBlob(trimmed);
  const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg';
  const safeFolder = folder.replace(/[^a-zA-Z0-9/_-]/g, '') || 'uploads';
  const safeKey = keyPrefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'item';
  const path = `public/${safeFolder}/${safeKey}/${Date.now()}-${cryptoRandomToken(5)}.${ext}`;
  const fileRef = storageRef(storage, path);
  await uploadBytes(fileRef, blob, {
    contentType: blob.type || 'image/jpeg',
    cacheControl: 'public, max-age=31536000',
  });
  return getDownloadURL(fileRef);
}

const ALLOWED_PUBLIC_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);
const MAX_PUBLIC_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Envia um arquivo de imagem selecionado no painel diretamente ao Firebase Storage (`public/<folder>/...`),
 * validando formato e limite de tamanho no cliente e usando data URL como fallback apenas no modo demo local.
 */
export async function uploadPublicImageFile(
  file: File,
  folder: string,
  keyPrefix: string,
): Promise<{ url: string; width: number; height: number }> {
  const mime = (file.type || '').toLowerCase();
  if (mime && !ALLOWED_PUBLIC_IMAGE_MIME_TYPES.has(mime)) {
    throw new Error('Formato de imagem não permitido. Envie JPG, PNG, WEBP, GIF ou AVIF.');
  }
  if (!file.size || file.size > MAX_PUBLIC_IMAGE_BYTES) {
    throw new Error('A imagem deve ter no máximo 10 MB.');
  }
  const optimized = await optimizeImageFileWithSquoosh(file, {
    maxEdge: 1920,
    quality: 82,
    pngLevel: 2,
  });

  const dataUrl = !isFirebaseConfigured || !storage ? await readFileAsDataUrlRaw(optimized.file) : '';
  let dimensions = { width: optimized.width, height: optimized.height };
  if (!dimensions.width || !dimensions.height) {
    const fallbackUrl = dataUrl || (await readFileAsDataUrlRaw(optimized.file));
    dimensions = await new Promise<{ width: number; height: number }>((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
      img.onerror = () => resolve({ width: 0, height: 0 });
      img.src = fallbackUrl;
    });
  }

  if (!isFirebaseConfigured || !storage) {
    return { url: dataUrl, ...dimensions };
  }

  const safeFolder = folder.replace(/[^a-zA-Z0-9/_-]/g, '') || 'uploads';
  const safeKey = keyPrefix.replace(/[^a-zA-Z0-9_-]/g, '') || 'item';
  const ext =
    optimized.mimeType === 'image/png'
      ? 'png'
      : optimized.mimeType === 'image/webp'
        ? 'webp'
        : optimized.mimeType === 'image/gif'
          ? 'gif'
          : optimized.mimeType === 'image/avif'
            ? 'avif'
            : optimized.file.name.toLowerCase().endsWith('.png')
              ? 'png'
              : 'jpg';
  const path = `public/${safeFolder}/${safeKey}/${Date.now()}-${cryptoRandomToken(5)}.${ext}`;
  const fileRef = storageRef(storage, path);
  await uploadBytes(fileRef, optimized.file, {
    contentType: optimized.mimeType || 'image/jpeg',
    cacheControl: 'public, max-age=31536000',
  });
  const url = await getDownloadURL(fileRef);
  return { url, ...dimensions };
}
