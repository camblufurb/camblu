import { API_BASE_URL, getAuthHeaders, isFirebaseConfigured } from './firebase';
import type { CertificateRecord } from '../types/domain';

export function isImportedPdfCertificate(cert: Pick<CertificateRecord, 'pdfStoragePath'>): boolean {
  return Boolean(cert.pdfStoragePath && cert.pdfStoragePath.trim().length > 0);
}

/**
 * Aciona o servidor para vincular certificados pendentes associados ao CPF salvo no perfil autenticado.
 * Retorna a quantidade de certificados recém-vinculados.
 */
export async function claimPendingCertificatesByCpfClient(): Promise<number> {
  if (!isFirebaseConfigured) return 0;
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/certificates/claim-by-cpf`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  if (!res.ok) return 0;
  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    claimedCount?: number;
  } | null;
  return payload?.ok && typeof payload.claimedCount === 'number' ? payload.claimedCount : 0;
}

/**
 * Baixa o PDF ou prévia de imagem de um certificado importado via endpoint autenticado,
 * garantindo que arquivos com CPF completo jamais sejam servidos publicamente.
 */
export async function fetchPrivateCertificateAssetBlob(
  certId: string,
  kind: 'pdf' | 'preview',
  signal?: AbortSignal,
): Promise<Blob> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `${API_BASE_URL}/certificates/${encodeURIComponent(certId)}/${kind}`,
    {
      method: 'GET',
      headers,
      signal,
    },
  );
  if (!res.ok) {
    const errPayload = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errPayload?.error || `Falha ao carregar arquivo do certificado (HTTP ${res.status}).`);
  }
  return res.blob();
}

/**
 * Converte uma prévia WebP/PNG em PNG via canvas para permitir download em PNG
 * mantendo exatamente o layout original do certificado importado.
 */
export async function convertImageBlobToPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não foi possível decodificar a prévia do certificado.'));
      el.src = objectUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || 1754;
    canvas.height = img.naturalHeight || 1240;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D indisponível neste navegador.');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((out) => {
        if (out) resolve(out);
        else reject(new Error('Falha ao converter prévia para PNG.'));
      }, 'image/png');
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
