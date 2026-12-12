import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';

export const GEMINI_MINUTES_MODEL = 'gemini-flash-lite-latest';

export interface AgendaFormatItemInput {
  id: string;
  title: string;
  notes: string;
}

export interface FormatMinutesBatchInput {
  meetingTitle?: string;
  gestaoName?: string;
  meetingDate?: string;
  items: AgendaFormatItemInput[];
  auth: GeminiAuthInput;
  fetchImpl?: typeof fetch;
}

export interface FormattedAgendaOutput {
  id: string;
  formattedText: string;
}

function sanitizePlainProse(raw: string): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/^```(?:json|markdown|text)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^#+\s+/gm, '')
    .replace(/^["“]|["”]$/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Deterministic formal converter used as a safety fallback if an external LLM call is unavailable.
 */
export function buildDeterministicInstitutionalFallback(title: string, notes: string): string {
  const cleanTitle = String(title || '').trim();
  const cleanNotes = String(notes || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line: string) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);

  if (cleanNotes.length === 0) {
    return cleanTitle
      ? `Em relação à pauta "${cleanTitle}", o tema foi submetido à apreciação dos membros presentes, registrando-se ciência da diretoria sem encaminhamentos adicionais.`
      : '';
  }

  const normalizedSentences = cleanNotes.map((sentence: string) => {
    const capitalized = sentence.charAt(0).toLowerCase() + sentence.slice(1);
    const trimmedEnd = capitalized.replace(/[.!;:,]+$/, '');
    return trimmedEnd;
  });

  const prefix = cleanTitle
    ? `Passando-se à tratativa da pauta "${cleanTitle}", procedeu-se à exposição e deliberação acerca dos seguintes pontos: `
    : 'Em continuidade à ordem do dia, tratou-se do seguinte ponto: ';

  const joined = normalizedSentences.join('; ');
  return `${prefix}${joined}. Após discussão entre os membros presentes, restaram aprovados os encaminhamentos pertinentes pela gestão.`;
}

/**
 * Transforms one or multiple raw meeting agenda notes into formal Brazilian institutional ata prose
 * (3rd person, impersonal, ABNT-ready, zero Markdown or invented facts) using `gemini-flash-lite-latest`.
 */
export async function formatAgendasWithFlashLite(
  input: FormatMinutesBatchInput,
): Promise<{ items: FormattedAgendaOutput[]; usedAi: boolean }> {
  const validItems = (input.items || [])
    .slice(0, 30)
    .map((item: AgendaFormatItemInput) => ({
      id: String(item.id || '').trim(),
      title: String(item.title || '').trim().slice(0, 240),
      notes: String(item.notes || '').trim().slice(0, 6000),
    }))
    .filter((item: AgendaFormatItemInput) => Boolean(item.id && (item.notes || item.title)));

  if (validItems.length === 0) {
    throw new Error('Escreva anotações em ao menos uma pauta antes de gerar a redação formal.');
  }

  if (validItems.length === 1) {
    const single = validItems[0];
    const promptLines = [
      'Você é o(a) Secretário(a) Geral do CAMBLU (Centro Acadêmico de Medicina de Blumenau — FURB).',
      'Transforme as anotações brutas da pauta abaixo em um parágrafo (ou parágrafos coesos) redigido em linguagem formal, impessoal e institucional, no formato padrão de Atas Acadêmicas brasileiras e normas da ABNT.',
      input.meetingTitle ? `Reunião: ${input.meetingTitle}` : '',
      input.gestaoName ? `Gestão: ${input.gestaoName}` : '',
      input.meetingDate ? `Data: ${input.meetingDate}` : '',
      single.title ? `Título da Pauta: ${single.title}` : '',
      `Anotações brutas da pauta:\n${single.notes}`,
      '',
      'REGRAS OBRIGATÓRIAS:',
      '- Escreva em terceira pessoa e voz passiva/impessoal própria de atas (ex.: "Passou-se à discussão acerca de...", "Restou deliberado que...", "Ficou acordado entre os diretores...").',
      '- Preserve rigorosamente todos os fatos, valores, datas, responsáveis, prazos e decisões presentes nas anotações.',
      '- NÃO invente informações, votos, valores ou nomes que não constem nas anotações.',
      '- NÃO repita o cabeçalho de abertura ou encerramento geral da reunião (escreva apenas o texto referente a esta pauta específica).',
      '- NÃO utilize Markdown, asteriscos, negrito, listas com marcadores, títulos numerados, hashtags ou emojis. Retorne apenas texto corrido puro.',
    ].filter(Boolean);

    const { payload } = await callGeminiGenerateContent({
      model: GEMINI_MINUTES_MODEL,
      auth: input.auth,
      fetchImpl: input.fetchImpl,
      body: {
        contents: [{ role: 'user', parts: [{ text: promptLines.join('\n') }] }],
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 1024,
        },
      },
    });

    const rawText = (payload.candidates || [])
      .flatMap((c) => c.content?.parts || [])
      .map((p) => p.text || '')
      .join('');
    const cleaned = sanitizePlainProse(rawText);

    if (!cleaned) {
      throw new Error('O serviço de redação retornou uma resposta vazia.');
    }

    return {
      items: [{ id: single.id, formattedText: cleaned }],
      usedAi: true,
    };
  }

  // Multi-item batch mode ("Arrumar todas")
  const serializedItems = validItems.map((item: AgendaFormatItemInput, idx: number) => ({
    id: item.id,
    ordem: idx + 1,
    tituloPauta: item.title || `Pauta ${idx + 1}`,
    anotacoesBrutas: item.notes,
  }));

  const batchPrompt = [
    'Você é o(a) Secretário(a) Geral do CAMBLU (Centro Acadêmico de Medicina de Blumenau — FURB).',
    'Transforme as anotações brutas de CADA pauta listada abaixo em redação formal, impessoal e institucional no padrão de Atas Acadêmicas brasileiras (ABNT).',
    input.meetingTitle ? `Reunião: ${input.meetingTitle}` : '',
    input.gestaoName ? `Gestão: ${input.gestaoName}` : '',
    input.meetingDate ? `Data: ${input.meetingDate}` : '',
    '',
    'REGRAS OBRIGATÓRIAS PARA CADA PAUTA:',
    '- Escreva em terceira pessoa e linguagem formal de ata ("Trataram-se dos encaminhamentos...", "Deliberou-se por...", "Registrou-se que...").',
    '- Mantenha 100% de fidelidade aos fatos, datas, valores, nomes e decisões informados nas anotações.',
    '- Não invente informações não mencionadas.',
    '- Não inclua cabeçalho ou encerramento geral da ata; gere apenas o texto formal correspondente a cada pauta.',
    '- Não use Markdown, asteriscos, bullets, títulos ou emojis; cada `formattedText` deve ser texto corrido puro.',
    '- Responda EXCLUSIVAMENTE com um JSON válido no formato: {"items": [{"id": string, "formattedText": string}]} contendo exatamente os mesmos IDs recebidos.',
    '',
    `PAUTAS_JSON:\n${JSON.stringify(serializedItems, null, 2)}`,
  ]
    .filter(Boolean)
    .join('\n');

  const { payload } = await callGeminiGenerateContent({
    model: GEMINI_MINUTES_MODEL,
    auth: input.auth,
    fetchImpl: input.fetchImpl,
    body: {
      contents: [{ role: 'user', parts: [{ text: batchPrompt }] }],
      generationConfig: {
        temperature: 0.25,
        maxOutputTokens: 4096,
        responseMimeType: 'application/json',
      },
    },
  });

  const rawJson = (payload.candidates || [])
    .flatMap((c) => c.content?.parts || [])
    .map((p) => p.text || '')
    .join('')
    .trim();

  const cleanedJson = rawJson
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const parsed = JSON.parse(cleanedJson) as {
    items?: Array<{ id?: string; formattedText?: string }>;
  };

  const byId = new Map<string, string>();
  if (Array.isArray(parsed?.items)) {
    for (const entry of parsed.items) {
      const id = String(entry?.id || '').trim();
      const prose = sanitizePlainProse(String(entry?.formattedText || ''));
      if (id && prose) {
        byId.set(id, prose);
      }
    }
  }

  const results: FormattedAgendaOutput[] = validItems.map((item: AgendaFormatItemInput) => ({
    id: item.id,
    formattedText:
      byId.get(item.id) || buildDeterministicInstitutionalFallback(item.title, item.notes),
  }));

  return {
    items: results,
    usedAi: byId.size > 0,
  };
}
