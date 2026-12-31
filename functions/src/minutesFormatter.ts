import { AI_MODELS, AI_THINKING_LEVELS } from './aiModels.js';
import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';

export const GEMINI_MINUTES_MODEL = AI_MODELS.flash;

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
 * Conversor determinístico para texto corrido simples usado como fallback caso o serviço de IA esteja indisponível.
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
  '- CONTEXTO ESTRUTURAL DO DOCUMENTO: O texto que você vai gerar NÃO é uma ata inteira isolada — ele será inserido como um ou mais parágrafos dentro de um documento maior (a Ata oficial completa), logo abaixo do título desta pauta.',
  '- O documento maior JÁ POSSUI cabeçalho institucional de abertura com data, nome da reunião, nome da gestão e identificação do CAMBLU — Medicina FURB, além do título desta pauta exibido imediatamente acima do texto.',
  '- PROIBIDO repetir abertura de ata ou contexto geral: NUNCA comece com expressões como "No dia X, durante a reunião Y da Gestão Z do Centro Acadêmico..." nem com repetições mecânicas como "Discutiu-se sobre [título da pauta]...". Vá direto ao ponto tratado.',
  '- USE O TÍTULO DA PAUTA COMO CONTEXTO SEMÂNTICO NATURAL: Integre o tema do título da pauta de maneira orgânica no sujeito ou na frase quando fizer sentido. Exemplo prático: se o título da pauta for "Secretaria" e a anotação bruta for "Explicado as funções da diretoria e delegada a função do Camblu mulher. Repassado tarefa de conferir informações do site novo camblu.org e email.", redija algo natural como: "A diretoria de Secretaria foi instruída sobre suas funções e atribuições, recebendo ainda a designação de acompanhar as demandas do CAMBLU Mulher. Também ficou responsável por conferir as informações do novo portal camblu.org e do e-mail institucional."',
  '- FLUIDEZ E COESÃO (EVITE COLAGEM TELEGRÁFICA): Não se limite a trocar verbos soltos por "Explicou-se... delegou-se... repassou-se...". Reescreva as anotações em prosa natural, fluida e bem estruturada em terceira pessoa, mantendo linguagem simples, direta e objetiva, sem uso excessivo da norma culta e sem juridiquês (evite termos arcaicos como "restou deliberado", "procedeu-se à", "submetido à apreciação", "anuência").',
  '- Preserve rigorosamente todos os fatos, links, valores, datas, responsáveis, prazos e decisões presentes nas anotações.',
  '- NÃO invente informações, votos, valores ou nomes que não constem nas anotações.',
  '- NÃO utilize Markdown, asteriscos, negrito, listas com marcadores, títulos numerados, hashtags ou emojis. Retorne apenas texto corrido puro.',
];

/**
 * Transforma anotações brutas de uma ou várias pautas de reunião em parágrafos coesos para compor a ata
 * (integrando o título da pauta como contexto, sem repetir cabeçalhos do documento maior, em linguagem simples e direta).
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
      'Redija os parágrafos referentes exclusivamente à pauta abaixo para serem incorporados dentro da Ata completa da reunião.',
      'Use linguagem simples, direta e objetiva em português claro, sem uso excessivo da norma culta.',
      input.meetingTitle ? `Contexto da reunião (já consta no cabeçalho da Ata, não repita): ${input.meetingTitle}` : '',
      input.gestaoName ? `Gestão (já consta no cabeçalho da Ata, não repita): ${input.gestaoName}` : '',
      input.meetingDate ? `Data (já consta no cabeçalho da Ata, não repita): ${input.meetingDate}` : '',
      single.title ? `Título/Tema desta pauta (use como contexto natural do que está sendo tratado): ${single.title}` : '',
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
          thinkingConfig: { thinkingLevel: AI_THINKING_LEVELS.flashLow },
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

  // Modo em lote para múltiplas pautas ("Arrumar todas")
  const serializedItems = validItems.map((item: AgendaFormatItemInput, idx: number) => ({
    id: item.id,
    ordem: idx + 1,
    tituloPauta: item.title || `Pauta ${idx + 1}`,
    anotacoesBrutas: item.notes,
  }));

  const batchPrompt = [
    'Você é o(a) Secretário(a) Geral do CAMBLU (Centro Acadêmico de Medicina de Blumenau — FURB).',
    'Transforme as anotações brutas de CADA pauta listada abaixo em parágrafos coesos para serem incorporados como seções dentro de um único documento maior (a Ata oficial da reunião).',
    'Use linguagem simples, direta e objetiva em português claro, sem uso excessivo da norma culta.',
    input.meetingTitle ? `Contexto da reunião (já consta no cabeçalho da Ata, não repita nas pautas): ${input.meetingTitle}` : '',
    input.gestaoName ? `Gestão (já consta no cabeçalho da Ata, não repita nas pautas): ${input.gestaoName}` : '',
    input.meetingDate ? `Data (já consta no cabeçalho da Ata, não repita nas pautas): ${input.meetingDate}` : '',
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
        thinkingConfig: { thinkingLevel: AI_THINKING_LEVELS.flashLow },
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
