import { AI_MODELS, AI_THINKING_LEVELS } from './aiModels.js';
import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';
import { digitsOnlyServer, isValidCpfServer, isValidEmailStrict } from './securityHelpers.js';

export const GEMINI_BULK_VALIDATOR_MODEL = AI_MODELS.flash;

export interface BulkGestaoMemberDraft {
  name: string;
  cpf: string;
  email: string;
}

export interface BulkGestaoExistingMember {
  id: string;
  name: string;
  cargo?: string;
  email?: string;
  cpf?: string;
}

export interface ValidatedBulkGestaoEntry {
  name: string;
  cpf: string;
  email: string;
  cpfValid: boolean;
  emailValid: boolean;
  matchedMemberId?: string;
  action: 'update' | 'add';
  issues: string[];
}

function normalizeNameKey(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanMemberName(raw: string): string {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

/**
 * Associa um registro extraído aos integrantes já cadastrados na gestão por e-mail, CPF ou nome completo normalizado.
 */
function findMatchingMemberId(
  entry: { name: string; cpf: string; email: string },
  existingMembers: BulkGestaoExistingMember[],
): string | undefined {
  const emailLower = entry.email.trim().toLowerCase();
  const cpfDigits = digitsOnlyServer(entry.cpf);
  const nameKey = normalizeNameKey(entry.name);

  if (emailLower) {
    const byEmail = existingMembers.find((m) => (m.email || '').trim().toLowerCase() === emailLower);
    if (byEmail) return byEmail.id;
  }
  if (cpfDigits.length === 11) {
    const byCpf = existingMembers.find((m) => digitsOnlyServer(m.cpf) === cpfDigits);
    if (byCpf) return byCpf.id;
  }
  if (nameKey.length >= 4) {
    const byName = existingMembers.find((m) => normalizeNameKey(m.name) === nameKey);
    if (byName) return byName.id;
  }
  return undefined;
}

/**
 * Executa validação determinística, deduplicação e associação contra os integrantes existentes da gestão.
 */
export function buildDeterministicBulkValidation(
  entries: BulkGestaoMemberDraft[],
  existingMembers: BulkGestaoExistingMember[],
): ValidatedBulkGestaoEntry[] {
  const existingIds = new Set(existingMembers.map((m) => m.id));
  const seenEmails = new Set<string>();
  const seenCpfs = new Set<string>();
  const seenNames = new Set<string>();
  const out: ValidatedBulkGestaoEntry[] = [];

  for (const raw of entries) {
    const name = cleanMemberName(raw.name);
    const cpf = digitsOnlyServer(raw.cpf).slice(0, 11);
    const email = String(raw.email || '').trim().toLowerCase().slice(0, 160);
    if (!name && !cpf && !email) continue;

    const cpfValid = isValidCpfServer(cpf);
    const emailValid = isValidEmailStrict(email);
    const issues: string[] = [];

    if (name.length < 3 || !name.includes(' ')) {
      issues.push('Verifique o nome completo');
    }
    if (!cpfValid) {
      issues.push(cpf ? 'CPF inválido (dígitos verificadores)' : 'CPF ausente');
    }
    if (!emailValid) {
      issues.push(email ? 'E-mail inválido' : 'E-mail ausente');
    }

    const nameKey = normalizeNameKey(name);
    if ((email && seenEmails.has(email)) || (cpf && seenCpfs.has(cpf)) || (nameKey && seenNames.has(nameKey))) {
      issues.push('Possível duplicata na lista colada');
    }
    if (email) seenEmails.add(email);
    if (cpf) seenCpfs.add(cpf);
    if (nameKey) seenNames.add(nameKey);

    const matched = findMatchingMemberId({ name, cpf, email }, existingMembers);
    const matchedMemberId = matched && existingIds.has(matched) ? matched : undefined;

    out.push({
      name,
      cpf,
      email,
      cpfValid,
      emailValid,
      ...(matchedMemberId ? { matchedMemberId } : {}),
      action: matchedMemberId ? 'update' : 'add',
      issues,
    });
  }

  return out;
}

/**
 * Utiliza o serviço de IA para validar e refinar a extração em massa de integrantes colados de mensagens,
 * aplicando em seguida validação determinística estrita de CPF/e-mail e vínculo com membros existentes.
 */
export async function validateBulkGestaoExtractionWithAi(params: {
  rawText: string;
  draftEntries: BulkGestaoMemberDraft[];
  existingMembers: BulkGestaoExistingMember[];
  auth: GeminiAuthInput;
  fetchImpl?: typeof fetch;
}): Promise<{ entries: ValidatedBulkGestaoEntry[]; usedAi: boolean }> {
  const rawText = String(params.rawText || '').trim().slice(0, 24000);
  const existingMembers = (params.existingMembers || []).slice(0, 120);
  const draftEntries = (params.draftEntries || []).slice(0, 120);

  if (!rawText && draftEntries.length === 0) {
    throw new Error('Cole as respostas dos membros antes de extrair e validar.');
  }

  const prompt = [
    'Você é um validador de dados cadastrais da diretoria do CAMBLU (Centro Acadêmico de Medicina de Blumenau).',
    'O usuário pediu no grupo da gestão que cada integrante enviasse uma linha no formato: Nome Completo, CPF, email.',
    'Abaixo estão: (1) o texto bruto colado do grupo (que pode conter prefixos de WhatsApp, datas, quebras de linha, espaços extras ou variações de pontuação), (2) a extração preliminar determinística e (3) a lista de membros já cadastrados na gestão.',
    '',
    'SUA TAREFA:',
    '- Valide e corrija a extração comparando rigorosamente com o TEXTO_BRUTO.',
    '- Garanta que nenhum integrante presente no TEXTO_BRUTO tenha sido ignorado ou mesclado incorretamente.',
    '- Remova prefixos de chat (como "[19:30, 15/12/2026] Fulano:") do nome completo.',
    '- Normalize `cpf` deixando apenas os 11 dígitos numéricos (ou string vazia se não informado) e `email` em minúsculas.',
    '- Se o integrante corresponder a alguém em `MEMBROS_EXISTENTES` (por e-mail, CPF ou nome completo equivalente), informe `matchedMemberId` com o `id` correspondente; caso contrário, `null`.',
    '- NÃO invente nomes, CPFs ou e-mails que não constem no TEXTO_BRUTO.',
    '- Responda EXCLUSIVAMENTE em JSON válido no formato:',
    '  {"entries": [{"name": string, "cpf": string, "email": string, "matchedMemberId": string | null}]}',
    '',
    `MEMBROS_EXISTENTES:\n${JSON.stringify(
      existingMembers.map((m) => ({
        id: m.id,
        name: m.name,
        email: m.email || '',
        cpf: m.cpf || '',
      })),
    )}`,
    '',
    `EXTRACAO_PRELIMINAR:\n${JSON.stringify(draftEntries)}`,
    '',
    `TEXTO_BRUTO:\n${rawText}`,
  ].join('\n');

  const { payload } = await callGeminiGenerateContent({
    model: GEMINI_BULK_VALIDATOR_MODEL,
    auth: params.auth,
    fetchImpl: params.fetchImpl,
    body: {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.1,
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
    entries?: Array<{
      name?: string;
      cpf?: string;
      email?: string;
      matchedMemberId?: string | null;
    }>;
  };

  if (!Array.isArray(parsed?.entries) || parsed.entries.length === 0) {
    return {
      entries: buildDeterministicBulkValidation(draftEntries, existingMembers),
      usedAi: false,
    };
  }

  const nonEmptyAiEntries = parsed.entries
    .map((item) => ({
      name: cleanMemberName(String(item?.name || '')),
      cpf: digitsOnlyServer(item?.cpf).slice(0, 11),
      email: String(item?.email || '').trim().toLowerCase().slice(0, 160),
      aiMatchedMemberId: String(item?.matchedMemberId || '').trim(),
    }))
    .filter((item) => Boolean(item.name || item.cpf || item.email));

  if (nonEmptyAiEntries.length === 0) {
    return {
      entries: buildDeterministicBulkValidation(draftEntries, existingMembers),
      usedAi: false,
    };
  }

  const existingIds = new Set(existingMembers.map((m) => m.id));
  const validated = buildDeterministicBulkValidation(nonEmptyAiEntries, existingMembers).map((row, idx) => {
    const aiMatch = nonEmptyAiEntries[idx]?.aiMatchedMemberId || '';
    if (!row.matchedMemberId && aiMatch && existingIds.has(aiMatch)) {
      return {
        ...row,
        matchedMemberId: aiMatch,
        action: 'update' as const,
      };
    }
    return row;
  });

  return {
    entries: validated,
    usedAi: true,
  };
}
