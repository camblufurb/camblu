import { AI_MODELS, AI_THINKING_LEVELS } from './aiModels.js';
import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';
import type { InlineImagePayload } from './productImageGenerator.js';

export const GEMINI_DESCRIPTION_MODEL = AI_MODELS.flash;

export interface ProductDescriptionInput {
  name: string;
  category?: string;
  sizes?: Array<{ size: string; stock?: number }>;
  details?: string[];
  currentDescription?: string;
  productImages?: InlineImagePayload[];
  apiKey: GeminiAuthInput;
}

/**
 * Gera uma descrição comercial clara e natural em português para um produto da Lojinha CAMBLU,
 * opcionalmente condicionada a fotos de referência do produto.
 */
export async function generateProductDescriptionWithFlashLite(
  input: ProductDescriptionInput,
): Promise<{ description: string; model: string }> {
  const cleanName = input.name.trim();
  if (!cleanName) {
    throw new Error('Informe o nome do produto antes de gerar a descrição com IA.');
  }

  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];
  if (Array.isArray(input.productImages)) {
    for (const img of input.productImages.slice(0, 2)) {
      if (img?.mimeType && img?.data) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      }
    }
  }

  const sizeList = (input.sizes || [])
    .map((s) => s.size?.trim())
    .filter(Boolean)
    .join(', ');
  const detailsList = (input.details || []).map((d) => d.trim()).filter(Boolean);

  const promptLines = [
    'Você é redator(a) oficial da Lojinha do CAMBLU (Centro Acadêmico de Medicina de Blumenau — MEDFURB).',
    'Escreva uma descrição comercial envolvente, clara e natural em português do Brasil para este produto oficial.',
    `Produto: ${cleanName}`,
    input.category ? `Categoria: ${input.category}` : '',
    sizeList ? `Tamanhos disponíveis: ${sizeList}` : '',
    detailsList.length ? `Especificações já informadas: ${detailsList.join(' | ')}` : '',
    input.currentDescription?.trim()
      ? `Rascunho atual (melhore e deixe mais atrativo sem perder fatos): ${input.currentDescription.trim()}`
      : '',
    parts.length > 0
      ? 'Use a(s) imagem(ns) de referência anexada(s) do produto para descrever com fidelidade detalhes visuais reais (cores, corte/modelagem, estampa, bordado, acabamento). Não invente características não visíveis ou não informadas.'
      : '',
    'Regras obrigatórias:',
    '- Escreva em 2 a 4 frases corridas e diretas (máximo ~380 caracteres), prontas para o card/página de compra.',
    '- Destaque conforto, acabamento, identidade acadêmica Medicina FURB / CAMBLU e praticidade no dia a dia universitário.',
    '- Não invente preços, porcentagens de desconto ou composições de tecido que não foram informadas.',
    '- Não use emojis, hashtags, títulos, aspas em volta do texto ou formatação Markdown.',
  ].filter(Boolean);

  parts.push({ text: promptLines.join('\n') });

  const { payload, resolvedModel } = await callGeminiGenerateContent({
    model: GEMINI_DESCRIPTION_MODEL,
    auth: input.apiKey,
    body: {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.55,
        maxOutputTokens: 640,
        thinkingConfig: { thinkingLevel: AI_THINKING_LEVELS.flashLow },
      },
    },
  });

  const text = (payload.candidates || [])
    .flatMap((c) => c.content?.parts || [])
    .map((p) => p.text || '')
    .join('')
    .trim()
    .replace(/^["“]|["”]$/g, '');

  if (!text) {
    throw new Error(`Resposta vazia do modelo ${resolvedModel}.`);
  }

  return {
    description: text,
    model: resolvedModel || GEMINI_DESCRIPTION_MODEL,
  };
}
