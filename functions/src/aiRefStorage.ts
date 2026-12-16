import type { Storage } from 'firebase-admin/storage';
import type { InlineImagePayload } from './productImageGenerator.js';

export const AI_REF_STORAGE_PREFIX = 'admin/ai-ref/';
const ALLOWED_REF_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif']);
const MAX_STORAGE_REF_BYTES = 15 * 1024 * 1024;

export interface StorageAiReferenceAsset {
  id: string;
  path: string;
  storagePath: string;
  label: string;
  sizeBytes?: number;
  updatedAt?: string;
}

export function formatAiReferenceLabel(filePath: string): string {
  const filename = filePath.split('/').pop() || 'campus-furb';
  const base = filename.replace(/\.[^.]+$/, '');
  return base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Campus FURB';
}

export function isValidAiRefStoragePath(rawPath: unknown): rawPath is string {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith(AI_REF_STORAGE_PREFIX)) return false;
  const relative = trimmed.slice(AI_REF_STORAGE_PREFIX.length);
  if (!relative || relative.includes('..') || relative.startsWith('/')) return false;
  const segments = relative.split('/');
  if (segments.some((seg) => !seg || !/^[a-zA-Z0-9._-]+$/.test(seg))) return false;
  const ext = trimmed.split('.').pop()?.toLowerCase() || '';
  return ALLOWED_REF_EXTENSIONS.has(ext);
}

function inferMimeType(storagePath: string, contentType?: unknown): string {
  if (typeof contentType === 'string') {
    const clean = contentType.split(';')[0].trim().toLowerCase();
    if (clean === 'image/png' || clean === 'image/jpeg' || clean === 'image/webp') {
      return clean;
    }
    if (clean === 'image/jpg') return 'image/jpeg';
  }
  const ext = storagePath.split('.').pop()?.toLowerCase() || '';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * Lista as imagens de referência do campus restritas à diretoria armazenadas em `admin/ai-ref/`.
 */
export async function listAiReferenceFiles(
  storageAdmin: Storage,
  bucketName: string,
): Promise<StorageAiReferenceAsset[]> {
  const bucket = storageAdmin.bucket(bucketName);
  const [files] = await bucket.getFiles({ prefix: AI_REF_STORAGE_PREFIX });
  return files
    .filter((f) => isValidAiRefStoragePath(f.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f, idx) => ({
      id: `furb-ref-${idx}`,
      path: f.name,
      storagePath: f.name,
      label: formatAiReferenceLabel(f.name),
      sizeBytes: typeof f.metadata?.size === 'string' || typeof f.metadata?.size === 'number'
        ? Number(f.metadata.size) || undefined
        : undefined,
      updatedAt: typeof f.metadata?.updated === 'string' ? f.metadata.updated : undefined,
    }));
}

/**
 * Baixa uma imagem de referência diretamente do Firebase Storage privado no servidor,
 * evitando exposição em assets públicos do Hosting ou transferências duplicadas via HTTP.
 */
export async function loadAiReferenceInlinePayload(
  storageAdmin: Storage,
  bucketName: string,
  storagePath: string,
): Promise<InlineImagePayload> {
  if (!isValidAiRefStoragePath(storagePath)) {
    throw new Error('Caminho de imagem de referência FURB inválido.');
  }
  const file = storageAdmin.bucket(bucketName).file(storagePath);
  const [exists] = await file.exists();
  if (!exists) {
    throw new Error(`Referência "${storagePath}" não encontrada no Storage privado.`);
  }
  const [metadata] = await file.getMetadata();
  const [buffer] = await file.download();
  if (!buffer || buffer.length === 0 || buffer.length > MAX_STORAGE_REF_BYTES) {
    throw new Error('Arquivo de referência FURB vazio ou acima do limite suportado.');
  }
  return {
    mimeType: inferMimeType(storagePath, metadata?.contentType),
    data: buffer.toString('base64'),
  };
}
