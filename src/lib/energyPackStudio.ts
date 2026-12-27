import { API_BASE_URL, getAuthHeaders, isFirebaseConfigured } from './firebase';
import { compressImageToInlinePayload } from './productAiStudio';
import { persistPublicImageDataUrl } from './storageUpload';
import type { EnergyCanSize } from '../types/domain';

/**
 * Comprime e persiste uma imagem 2D enviada pelo admin para um sabor de energético.
 */
export async function uploadEnergyFlavor2dImage(file: File, flavorId: string): Promise<string> {
  const compressed = await compressImageToInlinePayload(file, 1024);
  return persistPublicImageDataUrl(compressed.dataUrl, 'energy-pack', `${flavorId}-2d`);
}

/**
 * Chama o backend (mesmo modelo de imagem da Lojinha) para converter a imagem 2D da latinha
 * em uma textura UV cilíndrica 360° para o objeto 3D único otimizado, e persiste no Storage.
 */
export async function requestEnergyCan3dTexture(params: {
  image2dUrl: string;
  flavorId: string;
  flavorName: string;
  canSize: EnergyCanSize;
}): Promise<string> {
  const { image2dUrl, flavorId, flavorName, canSize } = params;
  const trimmed = image2dUrl.trim();
  if (!trimmed) {
    throw new Error('Envie ou informe uma imagem 2D do energético antes de transformar em 3D.');
  }

  if (!isFirebaseConfigured) {
    throw new Error('Geração de textura 3D via IA requer conexão com o backend Firebase.');
  }

  const body: Record<string, unknown> = {
    flavorName,
    canSize,
  };

  if (trimmed.startsWith('data:image/')) {
    const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (!match) {
      throw new Error('Formato de imagem 2D inválido.');
    }
    body.image = { mimeType: match[1], data: match[2] };
  } else {
    body.imageUrl = trimmed;
  }

  const res = await fetch(`${API_BASE_URL}/shop/energy-pack/generate-can-texture`, {
    method: 'POST',
    headers: await getAuthHeaders(),
    body: JSON.stringify(body),
  });

  const payload = (await res.json().catch(() => ({}))) as { dataUrl?: string; error?: string };
  if (!res.ok || !payload.dataUrl) {
    throw new Error(payload.error || `Falha HTTP ${res.status} ao gerar textura 3D da latinha.`);
  }

  return persistPublicImageDataUrl(payload.dataUrl, 'energy-pack-textures', `${flavorId}-3d`);
}
