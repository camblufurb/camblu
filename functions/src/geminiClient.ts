import { AI_MODELS_CONFIG } from './aiModels.js';

const AI_STUDIO_BASE = AI_MODELS_CONFIG.providers.aiStudioBaseUrl;

export type GeminiAuthInput =
  | string
  | {
      mode: 'vertex-adc' | 'api-key';
      projectId?: string;
      apiKey?: string;
      getAccessToken?: () => Promise<string>;
    };

export interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        inlineData?: { mimeType?: string; data?: string };
      }>;
    };
  }>;
}

export interface GeminiCallResult {
  payload: GeminiGenerateContentResponse;
  resolvedModel: string;
  transport: 'vertex-adc' | 'ai-studio';
}

let cachedToken: { token: string; expiresAtMs: number } | null = null;
const GEMINI_REQUEST_TIMEOUT_MS = 25_000;
const resolvedEndpointCache = new Map<
  string,
  { candidateModel: string; location: string; apiVersion: 'v1' | 'v1beta1' }
>();

function createTimeoutSignal(): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(GEMINI_REQUEST_TIMEOUT_MS)
    : undefined;
}

async function getDefaultVertexAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAtMs - 60_000) {
    return cachedToken.token;
  }
  const { applicationDefault } = await import('firebase-admin/app');
  const tokenRes = await applicationDefault().getAccessToken();
  const token = tokenRes.access_token;
  if (!token) {
    throw new Error('Não foi possível obter token OAuth ADC da Service Account para o Vertex AI.');
  }
  const ttlMs = (tokenRes.expires_in || 3600) * 1000;
  cachedToken = { token, expiresAtMs: Date.now() + ttlMs };
  return token;
}

/**
 * Mapeia aliases de modelos Gemini para seus candidatos canônicos no Vertex AI,
 * priorizando modelos ativos habilitados no projeto GCP seguido por fallbacks estáveis.
 */
export function resolveVertexModelCandidates(requestedModel: string): string[] {
  const direct = AI_MODELS_CONFIG.fallbacks[requestedModel];
  if (Array.isArray(direct) && direct.length > 0) {
    return [...direct];
  }
  const aliasTier = AI_MODELS_CONFIG.aliases[requestedModel];
  if (aliasTier) {
    const resolvedModel = AI_MODELS_CONFIG.models[aliasTier];
    const aliasFallbacks = AI_MODELS_CONFIG.fallbacks[resolvedModel];
    if (Array.isArray(aliasFallbacks) && aliasFallbacks.length > 0) {
      return [...aliasFallbacks];
    }
    return [resolvedModel];
  }
  return [requestedModel];
}

export function buildVertexEndpointUrl(
  projectId: string,
  location: string,
  modelId: string,
  apiVersion: 'v1' | 'v1beta1' = 'v1',
): string {
  const host =
    location === 'global'
      ? `https://aiplatform.googleapis.com/${apiVersion}`
      : `https://${location}-aiplatform.googleapis.com/${apiVersion}`;
  return `${host}/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(location)}/publishers/google/models/${encodeURIComponent(modelId)}:generateContent`;
}

/**
 * Transporte compartilhado para `generateContent` suportando:
 * - Vertex AI OAuth/ADC (faturamento e créditos nativos do Google Cloud nas Cloud Functions);
 * - Transporte por chave de API (mantido para testes unitários e chamadas explícitas).
 */
export async function callGeminiGenerateContent(params: {
  model: string;
  auth: GeminiAuthInput;
  body: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<GeminiCallResult> {
  const { model, auth, body, fetchImpl = fetch } = params;

  if (typeof auth === 'string' || auth.mode === 'api-key') {
    const apiKey = (typeof auth === 'string' ? auth : auth.apiKey || '').trim();
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY não configurada no servidor.');
    }

    const endpoint = `${AI_STUDIO_BASE}/${encodeURIComponent(model)}:generateContent`;
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      ...(fetchImpl === fetch ? { signal: createTimeoutSignal() } : {}),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${response.status}: ${errText.slice(0, 260)}`);
    }

    return {
      payload: (await response.json()) as GeminiGenerateContentResponse,
      resolvedModel: model,
      transport: 'ai-studio',
    };
  }

  const projectId = (auth.projectId || process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'camblu').trim();
  const accessToken = auth.getAccessToken ? await auth.getAccessToken() : await getDefaultVertexAccessToken();

  const candidates = resolveVertexModelCandidates(model);
  const attempts: Array<{ location: string; apiVersion: 'v1' | 'v1beta1' }> = [
    { location: 'global', apiVersion: 'v1' },
    { location: 'us-central1', apiVersion: 'v1' },
    { location: 'global', apiVersion: 'v1beta1' },
  ];
  const cacheKey = `${projectId}:${model}`;
  const useEndpointCache = fetchImpl === fetch;
  const cachedEndpoint = useEndpointCache ? resolvedEndpointCache.get(cacheKey) : undefined;
  const orderedPairs: Array<{ candidateModel: string; location: string; apiVersion: 'v1' | 'v1beta1' }> = [];
  if (cachedEndpoint) {
    orderedPairs.push(cachedEndpoint);
  }
  for (const candidateModel of candidates) {
    for (const attempt of attempts) {
      if (
        cachedEndpoint &&
        cachedEndpoint.candidateModel === candidateModel &&
        cachedEndpoint.location === attempt.location &&
        cachedEndpoint.apiVersion === attempt.apiVersion
      ) {
        continue;
      }
      orderedPairs.push({ candidateModel, location: attempt.location, apiVersion: attempt.apiVersion });
    }
  }

  const attemptErrors: string[] = [];

  for (const pair of orderedPairs) {
    const endpoint = buildVertexEndpointUrl(
      projectId,
      pair.location,
      pair.candidateModel,
      pair.apiVersion,
    );
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
      ...(fetchImpl === fetch ? { signal: createTimeoutSignal() } : {}),
    });

    if (response.ok) {
      if (useEndpointCache) {
        resolvedEndpointCache.set(cacheKey, pair);
      }
      return {
        payload: (await response.json()) as GeminiGenerateContentResponse,
        resolvedModel: pair.candidateModel,
        transport: 'vertex-adc',
      };
    }

    const errText = await response.text().catch(() => '');
    const msg = `Vertex AI (${pair.candidateModel} @ ${pair.location}/${pair.apiVersion}) HTTP ${response.status}: ${errText.slice(0, 180)}`;
    attemptErrors.push(msg);

    // Tenta a próxima região/modelo apenas quando o endpoint retornou 404 (indisponibilidade regional);
    // propaga imediatamente erros de permissão, cota ou argumento inválido sem retentativas redundantes.
    if (response.status !== 404) {
      if (useEndpointCache) {
        resolvedEndpointCache.delete(cacheKey);
      }
      throw new Error(msg);
    }
  }

  throw new Error(attemptErrors.slice(0, 4).join(' | ') || 'Nenhum endpoint Vertex AI respondeu com sucesso.');
}
