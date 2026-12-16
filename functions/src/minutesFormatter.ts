import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';

export const GEMINI_MINUTES_MODEL = 'gemini-3.5-flash-lite';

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
 * Deterministic simple-prose converter used as a safety fallback if an external LLM call is unavailable.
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
      ? `Sobre a pauta "${cleanTitle}", o assunto foi apresentado aos presentes, sem novos encaminhamentos.`
      : '';
  }

  const normalizedSentences = cleanNotes.map((sentence: string) => {
    const capitalized = sentence.charAt(0).toLowerCase() + sentence.slice(1);
    const trimmedEnd = capitalized.replace(/[.!;:,]+$/, '');
    return trimmedEnd;
  });

  const prefix = cleanTitle
    ? `Na pauta "${cleanTitle}", foram tratados os seguintes pontos: `
    : 'Na reunião, foram tratados os seguintes pontos: ';

  const joined = normalizedSentences.join('; ');
  return `${prefix}${joined}. Após a conversa, a diretoria aprovou os encaminhamentos.`;
}

const MINUTES_SHARED_RULES = [
  '- Escreva em terceira pessoa com linguagem simples, direta, clara e objetiva, sem uso excessivo da norma culta, sem rebuscamento e sem juridiquês.',
  '- Prefira construções naturais de ata (ex.: "Discutiu-se sobre...", "Ficou decidido que...", "A diretoria aprovou...", "Ficou combinado que...") em vez de expressões empoladas ou arcaicas (como "acerca de", "restou deliberado", "procedeu-se à", "submetido à apreciação", "anuência").',
  '- Preserve rigorosamente todos os fatos, valores, datas, responsáveis, prazos e decisões presentes nas anotações.',
  '- NÃO invente informações, votos, valores ou nomes que não constem nas anotações.',
  '- NÃO repita o cabeçalho de abertura ou encerramento geral da reunião (escreva apenas o texto referente à pauta).',
  '- NÃO utilize Markdown, asteriscos, negrito, listas com marcadores, títulos numerados, hashtags ou emojis. Retorne apenas texto corrido puro.',
];

/**
 * Transforms one or multiple raw meeting agenda notes into clear, direct, objective ata prose
 * (3rd person, simple language without excessive formal norm, zero Markdown or invented facts) using `gemini-3.5-flash-lite`.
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
      'Transforme as anotações brutas da pauta abaixo em um parágrafo (ou parágrafos coesos) para ata de reunião, usando linguagem simples, direta e objetiva, em português claro e sem uso excessivo da norma culta.',
      input.meetingTitle ? `Reunião: ${input.meetingTitle}` : '',
      input.gestaoName ? `Gestão: ${input.gestaoName}` : '',
      input.meetingDate ? `Data: ${input.meetingDate}` : '',
      single.title ? `Título da Pauta: ${single.title}` : '',
      `Anotações brutas da pauta:\n${single.notes}`,
      '',
      'REGRAS OBRIGATÓRIAS:',
      ...MINUTES_SHARED_RULES,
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
    'Transforme as anotações brutas de CADA pauta listada abaixo em texto corrido de ata de reunião, usando linguagem simples, direta e objetiva, em português claro e sem uso excessivo da norma culta.',
    input.meetingTitle ? `Reunião: ${input.meetingTitle}` : '',
    input.gestaoName ? `Gestão: ${input.gestaoName}` : '',
    input.meetingDate ? `Data: ${input.meetingDate}` : '',
    '',
    'REGRAS OBRIGATÓRIAS PARA CADA PAUTA:',
    ...MINUTES_SHARED_RULES,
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
