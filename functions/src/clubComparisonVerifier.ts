import { AI_MODELS, AI_THINKING_LEVELS } from './aiModels.js';
import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';

export const GEMINI_CLUB_COMPARISON_MODEL = AI_MODELS.flash;

export interface ComparisonRowInput {
  feature: string;
  comum: string | boolean;
  raro: string | boolean;
  epico: string | boolean;
  lendario: string | boolean;
}

export interface PlanSummaryForComparison {
  name: string;
  benefitsConfig: {
    shopDiscountPercent: number;
    regularEventDiscountPercent: number;
    secimedDiscountPercent: number;
  };
  perks: Array<{
    text: string;
    isNewAtTier?: boolean;
    cascadeToHigherTiers?: boolean;
  }>;
}

function sanitizeCell(val: unknown): string | boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const clean = val.trim().slice(0, 60);
    return clean || false;
  }
  return false;
}

function sanitizeRows(rawRows: unknown): ComparisonRowInput[] {
  if (!Array.isArray(rawRows)) return [];
  const out: ComparisonRowInput[] = [];
  for (const item of rawRows) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<ComparisonRowInput>;
    const feature = typeof obj.feature === 'string' ? obj.feature.trim().slice(0, 180) : '';
    if (!feature) continue;
    out.push({
      feature,
      comum: sanitizeCell(obj.comum),
      raro: sanitizeCell(obj.raro),
      epico: sanitizeCell(obj.epico),
      lendario: sanitizeCell(obj.lendario),
    });
    if (out.length >= 30) break;
  }
  return out;
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Verifica e consolida semanticamente a tabela comparativa determinística dos planos do Clube
 * usando IA, agrupando benefícios sobre o mesmo tema (ex.: faixas de desconto ou quantidades)
 * e removendo redundâncias sem inventar benefícios.
 */
export async function verifyClubComparisonWithGemini(params: {
  plans: Record<'comum' | 'raro' | 'epico' | 'lendario', PlanSummaryForComparison>;
  deterministicRows: ComparisonRowInput[];
  apiKey: GeminiAuthInput;
}): Promise<{ rows: ComparisonRowInput[]; verifiedByAi: boolean; summary: string }> {
  const fallbackRows = sanitizeRows(params.deterministicRows);
  if (fallbackRows.length === 0) {
    return { rows: [], verifiedByAi: false, summary: 'Nenhuma linha para verificar.' };
  }

  const prompt = [
    'Você é especialista em UX de tabelas comparativas de assinaturas do Clube CAMBLU (Medicina FURB).',
    'Receba a configuração dos 4 planos (Comum, Raro, Épico, Lendário) e uma pré-tabela gerada de forma determinística.',
    'Sua tarefa é REVISAR e CONSOLIDAR a tabela para que fique clara, sem repetições e sem perder nenhum benefício real.',
    '',
    'Regras obrigatórias:',
    '1. Mantenha as linhas numéricas de desconto derivadas de `benefitsConfig` com os valores exatos (ex.: "10% off", "100% Grátis", ou false quando 0%).',
    '2. Se houver benefícios textuais que tratam da MESMA coisa em planos diferentes com intensidades/textos diferentes (ex.: "10% de desconto em eventos" no Comum e "Ingresso gratuito em eventos" no Raro, ou "1 comida grátis" e "2 comidas grátis"), MESCLE em UMA única linha comparativa clara usando strings curtas por plano (ex.: "10% off" vs "100% Grátis", ou "1 item" vs "2 itens").',
    '3. Remova linhas textuais que apenas repetem exatamente os descontos já mostrados nas linhas numéricas de Lojinha, Eventos CAMBLU ou SECIMED.',
    '4. Preserve os demais benefícios (carteirinha digital, camiseta de calouros, parcerias Spaiq & Gorit PRO, etc.) usando true/false conforme a pré-tabela e os planos.',
    '5. Nunca invente benefícios, descontos ou nomes que não estejam nos planos fornecidos.',
    '6. Máximo de 30 linhas. Cada célula deve ser boolean (true/false) ou string curta (<= 40 caracteres).',
    '',
    'Responda EXCLUSIVAMENTE em JSON válido neste formato:',
    '{',
    '  "summary": "Resumo curto em PT-BR do que foi consolidado (1 frase).",',
    '  "rows": [',
    '    { "feature": "...", "comum": true, "raro": "10% off", "epico": "100% Grátis", "lendario": "100% Grátis" }',
    '  ]',
    '}',
    '',
    'Planos configurados:',
    JSON.stringify(params.plans),
    '',
    'Pré-tabela determinística:',
    JSON.stringify(fallbackRows),
  ].join('\n');

  const { payload } = await callGeminiGenerateContent({
    model: GEMINI_CLUB_COMPARISON_MODEL,
    auth: params.apiKey,
    body: {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.15,
        maxOutputTokens: 2048,
        thinkingConfig: { thinkingLevel: AI_THINKING_LEVELS.flashLow },
        responseMimeType: 'application/json',
      },
    },
  });

  const text = (payload.candidates || [])
    .flatMap((c) => c.content?.parts || [])
    .map((p) => p.text || '')
    .join('')
    .trim();

  const parsed = extractJsonObject(text);
  const verifiedRows = sanitizeRows(parsed?.rows);
  if (verifiedRows.length === 0) {
    return {
      rows: fallbackRows,
      verifiedByAi: false,
      summary: 'Mantida a tabela determinística padrão.',
    };
  }

  return {
    rows: verifiedRows,
    verifiedByAi: true,
    summary:
      typeof parsed?.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim().slice(0, 220)
        : 'Tabela comparativa consolidada e verificada com IA.',
  };
}
