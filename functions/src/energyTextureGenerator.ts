import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';
import { GEMINI_IMAGE_MODEL, type InlineImagePayload } from './productImageGenerator.js';

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

export interface GeneratedCanTextureResult {
  mimeType: string;
  dataUrl: string;
  promptUsed: string;
}

/**
 * Gera uma textura cilíndrica UV 360° (rótulo aberto e plano) para o modelo 3D único
 * da latinha de energético, usando o mesmo modelo de imagem da Lojinha (`GEMINI_IMAGE_MODEL`).
 */
export async function generateEnergyCanTextureWithNanoBanana(params: {
  sourceImage: InlineImagePayload;
  flavorName: string;
  canSize: '473ml' | '269ml';
  apiKey: GeminiAuthInput;
  fetchImpl?: typeof fetch;
}): Promise<GeneratedCanTextureResult> {
  const { sourceImage, flavorName, canSize, apiKey: auth, fetchImpl = fetch } = params;
  const mimeType = String(sourceImage.mimeType || '').trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIME.has(mimeType)) {
    throw new Error(`Formato inválido de imagem (${mimeType || 'desconhecido'}). Use PNG, JPEG ou WebP.`);
  }
  const cleanData = String(sourceImage.data || '').replace(/\s+/g, '');
  if (!cleanData || cleanData.length > 12_000_000) {
    throw new Error('Tamanho inválido de imagem base para geração da textura 3D.');
  }

  const safeFlavor = String(flavorName || 'Energético').trim().slice(0, 80);
  const prompt = [
    `Create a flat, seamless 2D cylindrical UV wrap label texture for a ${canSize} aluminum energy drink can based strictly on the provided reference can image (${safeFlavor}).`,
    'CRITICAL UV LAYOUT REQUIREMENTS:',
    '- Output ONLY the flat rectangular full-bleed unwrapped can artwork filling 100% of the canvas edge-to-edge (no 3D perspective, no can silhouette, no metallic top rim, no drop shadow, no background margin, no table).',
    '- Center the main front brand logo, flavor name, graphics, and colors accurately in the horizontal center (middle 50% width) of the texture, keeping the exact visual identity, typography, and color palette of the reference can.',
    '- Extend the left 25% and right 25% seamlessly with matching background patterns, subtle secondary brand accents, and clean nutrition/ingredients style graphic blocks so the left and right edges wrap together seamlessly around a 360-degree cylinder.',
    '- Even, flat studio lighting with zero specular glare stripes or perspective distortion, crisp high-contrast print-ready graphic finish.',
  ].join('\n');

  const { payload } = await callGeminiGenerateContent({
    model: GEMINI_IMAGE_MODEL,
    auth,
    fetchImpl,
    body: {
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType, data: cleanData } },
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: {
          aspectRatio: '16:9',
        },
      },
    },
  });

  const imagePart = payload.candidates?.[0]?.content?.parts?.find(
    (part) => part.inlineData?.data,
  );
  if (!imagePart?.inlineData?.data) {
    throw new Error('Não foi possível gerar a textura 3D da latinha a partir desta imagem.');
  }

  const outMime = imagePart.inlineData.mimeType || 'image/png';
  return {
    mimeType: outMime,
    dataUrl: `data:${outMime};base64,${imagePart.inlineData.data}`,
    promptUsed: prompt,
  };
}
