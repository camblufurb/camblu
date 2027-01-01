import { AI_MODELS } from './aiModels.js';
import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';

export const GEMINI_IMAGE_MODEL = AI_MODELS.image;

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

export interface InlineImagePayload {
  mimeType: string;
  data: string; // base64 sem prefixo data:
}

export interface ProductAiShotRequest {
  id: string;
  shotType: 'furb_individual' | 'furb_group' | 'studio_gradient';
  label: string;
  prompt: string;
  aspectRatio?: '1:1' | '4:3' | '3:4' | '16:9';
  referenceLabel?: string;
  referenceStoragePath?: string;
  referenceImage?: InlineImagePayload;
}

export interface GeneratedProductAiImage {
  id: string;
  shotType: ProductAiShotRequest['shotType'];
  label: string;
  mimeType: string;
  dataUrl: string;
  referenceLabel?: string;
  promptUsed: string;
}

function assertValidImage(img: InlineImagePayload, label: string): InlineImagePayload {
  const mimeType = String(img.mimeType || '').trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIME.has(mimeType)) {
    throw new Error(`Formato inválido em ${label} (${mimeType || 'desconhecido'}). Use PNG, JPEG ou WebP.`);
  }
  const cleanData = String(img.data || '').replace(/\s+/g, '');
  if (!cleanData || cleanData.length > 12_000_000) {
    throw new Error(`Tamanho inválido de imagem em ${label}.`);
  }
  return { mimeType, data: cleanData };
}

/**
 * Gera imagens editoriais/comerciais finais para um produto da Lojinha via serviço de IA,
 * condicionadas às fotos base do produto e a uma foto opcional de referência do campus FURB.
 */
export async function generateSingleProductShotWithNanoBanana(params: {
  productName?: string;
  productImages: InlineImagePayload[];
  shot: ProductAiShotRequest;
  apiKey: GeminiAuthInput;
  fetchImpl?: typeof fetch;
}): Promise<GeneratedProductAiImage> {
  const { productName, productImages, shot, apiKey: auth, fetchImpl = fetch } = params;
  if (!Array.isArray(productImages) || productImages.length === 0) {
    throw new Error('Envie pelo menos uma foto base do produto para gerar as imagens com IA.');
  }

  const validProducts = productImages.slice(0, 4).map((img, i) => assertValidImage(img, `produto #${i + 1}`));
  const validReference = shot.referenceImage
    ? assertValidImage(shot.referenceImage, 'referência FURB')
    : undefined;

  const parts: Array<{ text: string } | { inlineData: InlineImagePayload }> = [
    ...validProducts.map((img) => ({ inlineData: img })),
  ];
  if (validReference) {
    parts.push({ inlineData: validReference });
  }
  const cleanProductName = productName?.trim().slice(0, 140);
  const promptText = [
    cleanProductName ? `Nome do produto: ${cleanProductName}.` : '',
    shot.prompt.trim().slice(0, 4000),
  ]
    .filter(Boolean)
    .join('\n');
  parts.push({ text: promptText });

  const { payload } = await callGeminiGenerateContent({
    model: GEMINI_IMAGE_MODEL,
    auth,
    fetchImpl,
    body: {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: {
          aspectRatio: shot.aspectRatio || '1:1',
        },
      },
    },
  });

  const imagePart = payload.candidates?.[0]?.content?.parts?.find(
    (part) => part.inlineData?.data,
  );
  if (!imagePart?.inlineData?.data) {
    throw new Error(`O modelo ${GEMINI_IMAGE_MODEL} não retornou dados de imagem para "${shot.label}".`);
  }

  const outMime = imagePart.inlineData.mimeType || 'image/png';
  return {
    id: shot.id,
    shotType: shot.shotType,
    label: shot.label,
    mimeType: outMime,
    dataUrl: `data:${outMime};base64,${imagePart.inlineData.data}`,
    referenceLabel: shot.referenceLabel,
    promptUsed: promptText,
  };
}

export async function generateProductImagesWithNanoBanana(params: {
  productName?: string;
  productImages: InlineImagePayload[];
  shots: ProductAiShotRequest[];
  apiKey: GeminiAuthInput;
  fetchImpl?: typeof fetch;
}): Promise<{ model: string; images: GeneratedProductAiImage[] }> {
  const { productName, productImages, shots, apiKey, fetchImpl = fetch } = params;
  if (!Array.isArray(shots) || shots.length === 0 || shots.length > 4) {
    throw new Error('Solicite entre 1 e 4 variações de imagem por geração.');
  }

  const images = await Promise.all(
    shots.map((shot) =>
      generateSingleProductShotWithNanoBanana({
        productName,
        productImages,
        shot,
        apiKey,
        fetchImpl,
      }),
    ),
  );

  return {
    model: GEMINI_IMAGE_MODEL,
    images,
  };
}
