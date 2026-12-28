import { API_BASE_URL, getAuthHeaders, isFirebaseConfigured } from './firebase';
import { cryptoRandomInt, cryptoRandomToken } from './cryptoRandom';
import { readEphemeralValue, removeEphemeralValue, writeEphemeralValue } from './ephemeralStore';
import {
  countOpenSolicitations,
  countTotalAttachments,
  formatProtocolNumber,
  generateAccessKeyClient,
  hashAccessKeyClient,
  MAX_ATTACHMENTS_PER_EVENT,
  MAX_DEMAND_ATTACHMENT_BYTES,
  MAX_DEMO_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENTS_PER_DEMAND,
  normalizeAccessKey,
  normalizeDemand,
  normalizeProtocolNumber,
  redactTextForDiary,
  validateAttachmentFile,
} from './demands';
import { logError, logInfo, logWarn } from './logger';
import type {
  DemandAttachment,
  DemandEvent,
  DemandStatus,
  DemandSubmission,
  DemandTopic,
  PublicDiaryEvent,
  SavedAnonymousProtocol,
  UserProfile,
} from '../types/domain';

const LOCAL_DEMANDS_KEY = 'camblu.eproc.localDemands.v1';
const LOCAL_COUNTER_KEY = 'camblu.eproc.localCounter.v1';
const SAVED_PROTOCOLS_KEY = 'camblu.eproc.savedProtocols.v1';
const MULHER_UNLOCK_TOKEN_KEY = 'camblu.eproc.mulherUnlockToken';
export const LOCAL_DEMANDS_CHANGED_EVENT = 'camblu:local-demands-changed';

export function readMulherUnlockToken(): string | null {
  try {
    return sessionStorage.getItem(MULHER_UNLOCK_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveMulherUnlockToken(token: string | null | undefined): void {
  try {
    if (token) {
      sessionStorage.setItem(MULHER_UNLOCK_TOKEN_KEY, token);
    } else {
      sessionStorage.removeItem(MULHER_UNLOCK_TOKEN_KEY);
    }
  } catch {
    // Ignora erros de armazenamento
  }
}

export function clearMulherUnlockToken(): void {
  try {
    sessionStorage.removeItem(MULHER_UNLOCK_TOKEN_KEY);
  } catch {
    // Ignora erros de armazenamento
  }
}

export interface AnonymousCredentials {
  protocolNumber: string;
  accessKey: string;
}

export interface CreateDemandPayload {
  topic: DemandTopic;
  subject?: string;
  trackingMode: 'account' | 'anonymous';
  userAllowsPublic?: boolean;
  senderName?: string;
  senderEmail?: string;
  turma?: string;
  message: string;
  files?: File[];
  currentUser?: UserProfile | null;
}

export interface CreateDemandResult {
  demand: DemandSubmission;
  protocolNumber: string;
  accessKey: string | null;
  dispatchedEmail: boolean;
  usedLocalFallback: boolean;
}

export interface AdminDemandActionPayload {
  action: 'update' | 'request' | 'finalize';
  title?: string;
  message: string;
  nextStatus?: DemandStatus;
  requestedItems?: string[];
  dueDate?: string;
  notifyEmail?: boolean;
  publishToDiary?: boolean;
  publicSubject?: string | null;
  publicDemandText?: string;
  publicResolutionText?: string;
  publicEvents?: PublicDiaryEvent[];
  files?: File[];
}

export interface AdminCreateManualDemandPayload {
  topic: DemandTopic;
  subject?: string;
  turma?: string;
  senderName?: string;
  senderEmail?: string;
  anonymous?: boolean;
  status: DemandStatus;
  message: string;
  resolutionMessage?: string;
  isPublic: boolean;
  publicDemandText?: string;
  publicResolutionText?: string;
}

function isLocalhostRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

function canUseLocalFallback(): boolean {
  return !isFirebaseConfigured || isLocalhostRuntime();
}

function notifyLocalDemandsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(LOCAL_DEMANDS_CHANGED_EVENT));
  }
}

export function readLocalDemands(): DemandSubmission[] {
  const stored = readEphemeralValue<Array<Partial<DemandSubmission> & { id: string }>>(LOCAL_DEMANDS_KEY);
  if (!Array.isArray(stored)) return [];
  return stored.map((item) => normalizeDemand(item));
}

function writeLocalDemands(list: DemandSubmission[]) {
  try {
    writeEphemeralValue(LOCAL_DEMANDS_KEY, list);
    notifyLocalDemandsChanged();
  } catch (err) {
    logWarn('Demandas', 'Falha ao atualizar processos locais em memória', err);
  }
}

export function clearLocalDemandsMemory(): void {
  removeEphemeralValue(LOCAL_DEMANDS_KEY);
  removeEphemeralValue(LOCAL_COUNTER_KEY);
  removeEphemeralValue(LOCAL_MULHER_PIN_KEY);
}

function upsertLocalDemand(demand: DemandSubmission): DemandSubmission[] {
  const current = readLocalDemands();
  const idx = current.findIndex((item) => item.id === demand.id);
  const next = idx === -1 ? [demand, ...current] : current.map((item, i) => (i === idx ? demand : item));
  writeLocalDemands(next);
  return next;
}

function nextLocalProtocolNumber(): string {
  const year = new Date().getFullYear();
  const parsed = readEphemeralValue<{ year?: number; seq?: number }>(LOCAL_COUNTER_KEY) || {};
  const seq = parsed.year === year && typeof parsed.seq === 'number' ? parsed.seq + 1 : 1;
  writeEphemeralValue(LOCAL_COUNTER_KEY, { year, seq });
  return formatProtocolNumber(year, seq);
}

export function readSavedAnonymousProtocols(): SavedAnonymousProtocol[] {
  try {
    const raw = sessionStorage.getItem(SAVED_PROTOCOLS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is SavedAnonymousProtocol => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        protocolNumber: normalizeProtocolNumber(String(item.protocolNumber || '')),
        accessKey: normalizeAccessKey(String(item.accessKey || '')),
        topic: (item.topic || 'Demanda pessoal') as DemandTopic,
        ...(typeof item.subject === 'string' && item.subject.trim() ? { subject: item.subject.trim().slice(0, 140) } : {}),
        savedAt: typeof item.savedAt === 'string' && item.savedAt ? item.savedAt : new Date().toISOString(),
      }))
      .filter((item) => item.protocolNumber.length >= 6 && item.accessKey.length >= 4)
      .slice(0, 12);
  } catch {
    return [];
  }
}

export function saveAnonymousProtocolLocally(entry: SavedAnonymousProtocol): SavedAnonymousProtocol[] {
  const normalizedProto = normalizeProtocolNumber(entry.protocolNumber);
  const normalizedKey = normalizeAccessKey(entry.accessKey);
  const current = readSavedAnonymousProtocols().filter(
    (item) => normalizeProtocolNumber(item.protocolNumber) !== normalizedProto,
  );
  const next: SavedAnonymousProtocol[] = [
    {
      ...entry,
      protocolNumber: normalizedProto,
      accessKey: normalizedKey,
    },
    ...current,
  ].slice(0, 12);
  try {
    sessionStorage.setItem(SAVED_PROTOCOLS_KEY, JSON.stringify(next));
  } catch {
    // Ignora erros de armazenamento
  }
  return next;
}

export function removeSavedAnonymousProtocol(protocolNumber: string): SavedAnonymousProtocol[] {
  const target = normalizeProtocolNumber(protocolNumber);
  const next = readSavedAnonymousProtocols().filter(
    (item) => normalizeProtocolNumber(item.protocolNumber) !== target,
  );
  try {
    sessionStorage.setItem(SAVED_PROTOCOLS_KEY, JSON.stringify(next));
  } catch {
    // Ignora erros de armazenamento
  }
  return next;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Não foi possível ler o arquivo "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

async function tryApiJson<T>(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; includeAuth?: boolean; includeMulherUnlock?: boolean },
): Promise<{ status: 'ok'; data: T } | { status: 'http_error'; code: number; message: string } | { status: 'unavailable' }> {
  if (!isFirebaseConfigured) {
    return { status: 'unavailable' };
  }
  try {
    const baseHeaders: Record<string, string> = options.includeAuth
      ? await getAuthHeaders()
      : { 'Content-Type': 'application/json' };
    const unlockToken = options.includeAuth && options.includeMulherUnlock ? readMulherUnlockToken() : null;
    const headers: Record<string, string> = unlockToken
      ? { ...baseHeaders, 'X-Mulher-Unlock-Token': unlockToken }
      : baseHeaders;
    const timeoutSignal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(25_000)
        : undefined;
    const res = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method || 'POST',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      ...(timeoutSignal ? { signal: timeoutSignal } : {}),
    });

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      // O fallback SPA do Vite em localhost retorna text/html para /api/* quando as Functions não estão com proxy
      if (canUseLocalFallback()) {
        logWarn('Demandas', `API ${path} indisponível no ambiente local (content-type=${contentType}); usando modo local eProc.`);
        return { status: 'unavailable' };
      }
      return { status: 'http_error', code: res.status, message: `Resposta inesperada do servidor (HTTP ${res.status}).` };
    }

    const payload = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!res.ok) {
      if (res.status === 404 && canUseLocalFallback() && !payload?.error) {
        return { status: 'unavailable' };
      }
      return {
        status: 'http_error',
        code: res.status,
        message: payload?.error || `Falha na operação (HTTP ${res.status}).`,
      };
    }

    if (!payload) {
      return { status: 'http_error', code: res.status, message: 'Resposta vazia do servidor.' };
    }
    return { status: 'ok', data: payload };
  } catch (err) {
    if (canUseLocalFallback()) {
      logWarn('Demandas', `Falha de rede em ${path} no ambiente local; usando modo local eProc.`, err);
      return { status: 'unavailable' };
    }
    logError('Demandas', `tryApiJson(${path})`, err);
    return { status: 'http_error', code: 0, message: 'Sem conexão com o servidor. Tente novamente.' };
  }
}

async function attachFilesToLocalEvent(params: {
  demandId: string;
  eventId: string;
  files: File[];
  uploadedBy: 'solicitante' | 'diretoria';
}): Promise<DemandSubmission> {
  const list = readLocalDemands();
  const target = list.find((d) => d.id === params.demandId);
  if (!target) throw new Error('Processo não encontrado.');

  const newAttachments: DemandAttachment[] = [];
  for (const file of params.files.slice(0, MAX_ATTACHMENTS_PER_EVENT)) {
    const check = validateAttachmentFile(file, MAX_DEMO_ATTACHMENT_BYTES);
    if (!check.ok) throw new Error(check.error);
    if (countTotalAttachments(target.events) + newAttachments.length >= MAX_TOTAL_ATTACHMENTS_PER_DEMAND) {
      throw new Error(`Limite máximo de ${MAX_TOTAL_ATTACHMENTS_PER_DEMAND} anexos por processo atingido.`);
    }
    const dataUrl = await readFileAsDataUrl(file);
    newAttachments.push({
      id: `att-${Date.now().toString(36)}-${cryptoRandomToken(4)}`,
      fileName: file.name.slice(0, 120),
      contentType: check.contentType,
      sizeBytes: file.size,
      downloadUrl: dataUrl,
      uploadedAt: new Date().toISOString(),
      uploadedBy: params.uploadedBy,
    });
  }

  const nowIso = new Date().toISOString();
  const updated: DemandSubmission = {
    ...target,
    events: target.events.map((ev) =>
      ev.id === params.eventId
        ? { ...ev, attachments: [...(ev.attachments || []), ...newAttachments] }
        : ev,
    ),
    updatedAt: nowIso,
  };
  upsertLocalDemand(updated);
  return updated;
}

async function uploadEventAttachmentsApi(params: {
  demandId: string;
  eventId: string;
  files: File[];
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<DemandSubmission | null> {
  let latestDemand: DemandSubmission | null = null;
  for (const file of params.files.slice(0, MAX_ATTACHMENTS_PER_EVENT)) {
    const check = validateAttachmentFile(file, MAX_DEMAND_ATTACHMENT_BYTES);
    if (!check.ok) throw new Error(check.error);
    const dataUrl = await readFileAsDataUrl(file);
    const res = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>(`/demands/${params.demandId}/attachments`, {
      method: 'POST',
      includeAuth: params.includeAuth,
      includeMulherUnlock: params.includeAuth,
      body: {
        eventId: params.eventId,
        fileName: file.name,
        contentType: check.contentType,
        dataBase64: dataUrl,
        ...(params.creds ? { protocolNumber: params.creds.protocolNumber, accessKey: params.creds.accessKey } : {}),
      },
    });
    if (res.status === 'http_error') {
      throw new Error(res.message);
    }
    if (res.status === 'ok') {
      latestDemand = normalizeDemand(res.data.demand);
    }
  }
  return latestDemand;
}

export async function createDemandProcess(payload: CreateDemandPayload): Promise<CreateDemandResult> {
  const files = payload.files || [];
  for (const file of files.slice(0, MAX_ATTACHMENTS_PER_EVENT)) {
    const check = validateAttachmentFile(file, MAX_DEMAND_ATTACHMENT_BYTES);
    if (!check.ok) throw new Error(check.error);
  }

  const isAnonymous = payload.trackingMode === 'anonymous';
  logInfo('Demandas', 'Autuando processo eProc', { topic: payload.topic, trackingMode: payload.trackingMode });

  const apiRes = await tryApiJson<{
    ok: boolean;
    id: string;
    protocolNumber: string;
    accessKey: string | null;
    eventId: string;
    dispatchedEmail: boolean;
    demand: DemandSubmission;
  }>('/demands/send', {
    method: 'POST',
    includeAuth: !isAnonymous,
    body: {
      topic: payload.topic,
      subject: payload.subject?.trim() || undefined,
      trackingMode: payload.trackingMode,
      anonymous: isAnonymous,
      userAllowsPublic: Boolean(payload.userAllowsPublic),
      senderName: isAnonymous ? undefined : payload.senderName?.trim(),
      senderEmail: isAnonymous ? undefined : payload.senderEmail?.trim(),
      turma: payload.turma?.trim() || undefined,
      message: payload.message.trim(),
    },
  });

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }

  if (apiRes.status === 'ok') {
    let finalDemand = normalizeDemand(apiRes.data.demand);
    if (files.length > 0 && apiRes.data.eventId) {
      const updated = await uploadEventAttachmentsApi({
        demandId: finalDemand.id,
        eventId: apiRes.data.eventId,
        files,
        includeAuth: !isAnonymous,
        creds:
          isAnonymous && apiRes.data.accessKey
            ? { protocolNumber: apiRes.data.protocolNumber, accessKey: apiRes.data.accessKey }
            : undefined,
      });
      if (updated) finalDemand = updated;
    }
    return {
      demand: finalDemand,
      protocolNumber: apiRes.data.protocolNumber,
      accessKey: apiRes.data.accessKey,
      dispatchedEmail: Boolean(apiRes.data.dispatchedEmail),
      usedLocalFallback: false,
    };
  }

  // Fallback de desenvolvimento local / modo demo
  if (!isAnonymous && !payload.currentUser) {
    throw new Error('Faça login com sua Conta Google ou selecione o envio anônimo.');
  }

  const nowIso = new Date().toISOString();
  const id = `dem-local-${Date.now().toString(36)}-${cryptoRandomToken(4)}`;
  const protocolNumber = nextLocalProtocolNumber();
  const accessKey = isAnonymous ? generateAccessKeyClient() : null;
  const accessKeyHash = accessKey ? await hashAccessKeyClient(protocolNumber, accessKey) : undefined;
  const initialEventId = `evt-${Date.now().toString(36)}-1`;
  const confidential = payload.topic === 'CAMBLU Mulher';

  const initialEvent: DemandEvent = {
    id: initialEventId,
    sequence: 1,
    type: 'abertura',
    authorRole: 'solicitante',
    authorLabel: isAnonymous
      ? 'Solicitante (Anônimo)'
      : payload.senderName?.trim() || payload.currentUser?.name || payload.currentUser?.email || 'Solicitante',
    title: confidential ? 'Autuação Sigilosa — CAMBLU Mulher' : 'Autuação da Demanda',
    message: payload.message.trim(),
    resultingStatus: 'recebida',
    createdAt: nowIso,
  };

  let created: DemandSubmission = normalizeDemand({
    id,
    protocolNumber,
    accessKeyHash,
    topic: payload.topic,
    subject: payload.subject?.trim() || undefined,
    status: 'recebida',
    trackingMode: payload.trackingMode,
    ownerUid: isAnonymous ? null : payload.currentUser?.uid || null,
    senderName: isAnonymous ? null : payload.senderName?.trim() || payload.currentUser?.name || null,
    senderEmail: isAnonymous ? null : payload.senderEmail?.trim() || payload.currentUser?.email || null,
    turma: payload.turma?.trim() || null,
    anonymous: isAnonymous,
    confidential,
    userAllowsPublic: Boolean(payload.userAllowsPublic),
    isPublic: false,
    publicDemandText: null,
    publicResolutionText: null,
    publishedAt: null,
    message: payload.message.trim(),
    events: [initialEvent],
    pendingRequestCount: 0,
    revisionCount: 0,
    evaluation: null,
    dispatchedEmail: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    closedAt: null,
  });

  upsertLocalDemand(created);

  if (files.length > 0) {
    created = await attachFilesToLocalEvent({
      demandId: created.id,
      eventId: initialEventId,
      files,
      uploadedBy: 'solicitante',
    });
  }

  return {
    demand: created,
    protocolNumber,
    accessKey,
    dispatchedEmail: false,
    usedLocalFallback: true,
  };
}

export async function lookupDemandByProtocol(params: {
  protocolNumber: string;
  accessKey?: string;
  currentUser?: UserProfile | null;
  isAdmin?: boolean;
  knownDemands?: DemandSubmission[];
}): Promise<DemandSubmission> {
  const normalizedProto = normalizeProtocolNumber(params.protocolNumber);
  const normalizedKey = params.accessKey ? normalizeAccessKey(params.accessKey) : '';

  if (!normalizedProto || normalizedProto.length < 6) {
    throw new Error('Informe um número de protocolo válido (ex.: CAMBLU-2026-0001).');
  }

  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>('/demands/lookup', {
    method: 'POST',
    includeAuth: Boolean(params.currentUser),
    includeMulherUnlock: Boolean(params.currentUser),
    body: {
      protocolNumber: normalizedProto,
      accessKey: normalizedKey || undefined,
    },
  });

  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }
  if (apiRes.status === 'http_error') {
    // Verifica também o armazenamento local em localhost antes de retornar 404
    if (canUseLocalFallback()) {
      const localMatch = await findLocalDemandWithAuth(
        normalizedProto,
        normalizedKey,
        params.currentUser,
        params.isAdmin,
        params.knownDemands,
      );
      if (localMatch) return localMatch;
    }
    throw new Error(apiRes.message);
  }

  const found = await findLocalDemandWithAuth(
    normalizedProto,
    normalizedKey,
    params.currentUser,
    params.isAdmin,
    params.knownDemands,
  );
  if (!found) {
    throw new Error('Protocolo não encontrado ou chave de acesso inválida.');
  }
  return found;
}

function redactUnifiedDemandForRequesterDemo(demand: DemandSubmission): DemandSubmission {
  const isUnified = Array.isArray(demand.mergedProtocols) && demand.mergedProtocols.length > 0;
  if (!isUnified) return demand;
  return {
    ...demand,
    sharedWithViewer: true,
    ownerUid: null,
    participantUids: [],
    senderName: '[REDACTED]',
    senderEmail: null,
    subject: demand.subject ? redactTextForDiary(demand.subject) : demand.subject,
    message: redactTextForDiary(demand.message),
    events: demand.events.map((ev) => ({
      ...ev,
      authorLabel:
        ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
          ? ev.authorLabel
          : '[REDACTED]',
      title: redactTextForDiary(ev.title),
      message: redactTextForDiary(ev.message),
    })),
  };
}

async function findLocalDemandWithAuth(
  normalizedProto: string,
  normalizedKey: string,
  currentUser?: UserProfile | null,
  isAdmin?: boolean,
  knownDemands?: DemandSubmission[],
): Promise<DemandSubmission | null> {
  const pool = [...readLocalDemands(), ...(knownDemands || [])];
  let target = pool.find((d) => normalizeProtocolNumber(d.protocolNumber) === normalizedProto);
  if (!target) return null;
  if (target.mergedIntoId) {
    target = pool.find((d) => d.id === target!.mergedIntoId) || target;
  }

  const normalized = normalizeDemand(target);
  if (isAdmin) return normalized;
  const isParticipant =
    Boolean(currentUser?.uid) &&
    (target.ownerUid === currentUser!.uid ||
      Boolean(target.participantUids?.includes(currentUser!.uid)) ||
      Boolean(target.sharedWithViewer));
  if (isParticipant) {
    return redactUnifiedDemandForRequesterDemo(normalized);
  }
  if (target.trackingMode === 'account' && !normalizedKey) {
    throw new Error(
      'Este protocolo está vinculado a uma Conta Google. Faça login com a conta utilizada na abertura para consultá-lo.',
    );
  }

  if (!normalizedKey) {
    throw new Error('Informe a Chave de Acesso recebida no comprovante do protocolo anônimo.');
  }
  const candidateHash = await hashAccessKeyClient(target.protocolNumber, normalizedKey);
  if (
    (target.accessKeyHash && target.accessKeyHash === candidateHash) ||
    (target.accessKeyDemo && normalizeAccessKey(target.accessKeyDemo) === normalizedKey)
  ) {
    return redactUnifiedDemandForRequesterDemo(normalized);
  }
  // Verifica credenciais anônimas das origens absorvidas na unificação
  if (Array.isArray(target.mergedProtocols) && target.mergedProtocols.length > 0) {
    for (const srcProto of target.mergedProtocols) {
      const srcDoc = pool.find((d) => normalizeProtocolNumber(d.protocolNumber) === normalizeProtocolNumber(srcProto));
      if (!srcDoc) continue;
      const srcHash = await hashAccessKeyClient(srcDoc.protocolNumber, normalizedKey);
      if (
        (srcDoc.accessKeyHash && srcDoc.accessKeyHash === srcHash) ||
        (srcDoc.accessKeyDemo && normalizeAccessKey(srcDoc.accessKeyDemo) === normalizedKey)
      ) {
        return redactUnifiedDemandForRequesterDemo(normalized);
      }
    }
  }
  return null;
}

export async function respondToDemand(params: {
  demand: DemandSubmission;
  message: string;
  inReplyToEventId?: string;
  entryKind?: 'informacao' | 'solicitacao';
  eventTitle?: string;
  files?: File[];
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<DemandSubmission> {
  const cleanMsg = params.message.trim();
  if (cleanMsg.length < 2) {
    throw new Error('Escreva sua resposta ou observação antes de enviar.');
  }

  const isNewRequest = params.entryKind === 'solicitacao';
  const cleanEventTitle = (params.eventTitle || '').trim().slice(0, 120);
  const files = params.files || [];
  const apiRes = await tryApiJson<{ ok: boolean; eventId: string; demand: DemandSubmission }>(
    `/demands/${params.demand.id}/respond`,
    {
      method: 'POST',
      includeAuth: params.includeAuth,
      body: {
        message: cleanMsg,
        inReplyToEventId: isNewRequest ? undefined : params.inReplyToEventId || undefined,
        entryKind: params.entryKind || 'informacao',
        eventTitle: cleanEventTitle || undefined,
        ...(params.creds ? { protocolNumber: params.creds.protocolNumber, accessKey: params.creds.accessKey } : {}),
      },
    },
  );

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }

  if (apiRes.status === 'ok') {
    let updated = normalizeDemand(apiRes.data.demand);
    if (files.length > 0 && apiRes.data.eventId) {
      const withFiles = await uploadEventAttachmentsApi({
        demandId: updated.id,
        eventId: apiRes.data.eventId,
        files,
        creds: params.creds,
        includeAuth: params.includeAuth,
      });
      if (withFiles) updated = withFiles;
    }
    return updated;
  }

  // Fallback local
  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === params.demand.id) || params.demand;
  if (base.status === 'finalizada') {
    throw new Error('Este protocolo está finalizado. Solicite revisão para reabri-lo.');
  }

  const nowIso = new Date().toISOString();
  const eventId = `evt-${Date.now().toString(36)}-${cryptoRandomToken(4)}`;
  const openSols = base.events.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled);
  const replyTarget =
    !isNewRequest && params.inReplyToEventId && openSols.some((ev) => ev.id === params.inReplyToEventId)
      ? params.inReplyToEventId
      : !isNewRequest && openSols.length === 1
        ? openSols[0].id
        : undefined;

  const updatedEvents = base.events.map((ev) => {
    if (!isNewRequest && ev.type === 'solicitacao' && !ev.requestFulfilled) {
      if (replyTarget ? ev.id === replyTarget : openSols.length > 0 && !params.inReplyToEventId) {
        return { ...ev, requestFulfilled: true };
      }
    }
    return ev;
  });

  const nextSeq = (updatedEvents[updatedEvents.length - 1]?.sequence || updatedEvents.length) + 1;
  const replyEvent: DemandEvent = {
    id: eventId,
    sequence: nextSeq,
    type: 'resposta_usuario',
    authorRole: 'solicitante',
    authorLabel: base.anonymous ? 'Solicitante (Anônimo)' : base.senderName || base.senderEmail || 'Solicitante',
    title:
      cleanEventTitle ||
      (isNewRequest
        ? 'Nova Solicitação / Pedido ao CAMBLU'
        : replyTarget
          ? 'Resposta à Solicitação da Diretoria'
          : 'Informação / Manifestação do Solicitante'),
    message: cleanMsg,
    inReplyToEventId: replyTarget,
    resultingStatus: 'respondida_usuario',
    createdAt: nowIso,
  };

  const finalEvents = [...updatedEvents, replyEvent];
  let updated: DemandSubmission = {
    ...base,
    events: finalEvents,
    status: 'respondida_usuario',
    pendingRequestCount: countOpenSolicitations(finalEvents),
    updatedAt: nowIso,
  };
  upsertLocalDemand(updated);

  if (files.length > 0) {
    updated = await attachFilesToLocalEvent({
      demandId: updated.id,
      eventId,
      files,
      uploadedBy: 'solicitante',
    });
  }
  return redactUnifiedDemandForRequesterDemo(updated);
}

export async function evaluateDemandProcess(params: {
  demand: DemandSubmission;
  rating: number;
  comment?: string;
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<DemandSubmission> {
  const safeRating = Math.round(params.rating);
  if (safeRating < 1 || safeRating > 5) {
    throw new Error('Escolha uma nota de 1 a 5 estrelas.');
  }

  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>(
    `/demands/${params.demand.id}/evaluate`,
    {
      method: 'POST',
      includeAuth: params.includeAuth,
      body: {
        rating: safeRating,
        comment: params.comment?.trim() || undefined,
        ...(params.creds ? { protocolNumber: params.creds.protocolNumber, accessKey: params.creds.accessKey } : {}),
      },
    },
  );

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }

  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === params.demand.id) || params.demand;
  if (base.status !== 'finalizada') throw new Error('Protocolo precisa estar finalizado para avaliação.');
  if (base.evaluation) throw new Error('Este protocolo já foi avaliado.');

  const nowIso = new Date().toISOString();
  const cleanComment = params.comment?.trim() || undefined;
  const evaluation = { rating: safeRating, comment: cleanComment, submittedAt: nowIso };
  const nextSeq = (base.events[base.events.length - 1]?.sequence || base.events.length) + 1;
  const evalEvent: DemandEvent = {
    id: `evt-${Date.now().toString(36)}-eval`,
    sequence: nextSeq,
    type: 'avaliacao',
    authorRole: 'solicitante',
    authorLabel: base.anonymous ? 'Solicitante (Anônimo)' : base.senderName || base.senderEmail || 'Solicitante',
    title: `Avaliação Registrada (${safeRating}/5)`,
    message: cleanComment || `Atendimento avaliado com nota ${safeRating} de 5.`,
    resultingStatus: 'finalizada',
    createdAt: nowIso,
  };

  const updated: DemandSubmission = {
    ...base,
    evaluation,
    events: [...base.events, evalEvent],
    updatedAt: nowIso,
  };
  upsertLocalDemand(updated);
  return updated;
}

export async function reopenDemandForRevision(params: {
  demand: DemandSubmission;
  comment: string;
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<DemandSubmission> {
  const cleanComment = params.comment.trim();
  if (cleanComment.length < 10) {
    throw new Error('Descreva o motivo do pedido de revisão com pelo menos 10 caracteres.');
  }

  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>(
    `/demands/${params.demand.id}/reopen`,
    {
      method: 'POST',
      includeAuth: params.includeAuth,
      body: {
        comment: cleanComment,
        ...(params.creds ? { protocolNumber: params.creds.protocolNumber, accessKey: params.creds.accessKey } : {}),
      },
    },
  );

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }

  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === params.demand.id) || params.demand;
  if (base.status !== 'finalizada') throw new Error('Apenas protocolos finalizados podem ser reabertos.');

  const nowIso = new Date().toISOString();
  const nextRevision = (base.revisionCount || 0) + 1;
  const nextSeq = (base.events[base.events.length - 1]?.sequence || base.events.length) + 1;
  const revEvent: DemandEvent = {
    id: `evt-${Date.now().toString(36)}-rev`,
    sequence: nextSeq,
    type: 'revisao',
    authorRole: 'solicitante',
    authorLabel: base.anonymous ? 'Solicitante (Anônimo)' : base.senderName || base.senderEmail || 'Solicitante',
    title: `Pedido de Revisão #${nextRevision} (Reabertura)`,
    message: cleanComment,
    resultingStatus: 'em_revisao',
    createdAt: nowIso,
  };

  const updated: DemandSubmission = {
    ...base,
    status: 'em_revisao',
    revisionCount: nextRevision,
    closedAt: null,
    evaluation: null,
    events: [...base.events, revEvent],
    updatedAt: nowIso,
  };
  upsertLocalDemand(updated);
  return updated;
}

export async function dispatchAdminDemandAction(
  demand: DemandSubmission,
  payload: AdminDemandActionPayload,
): Promise<{ demand: DemandSubmission; notifiedByEmail: boolean }> {
  const cleanMsg = payload.message.trim();
  if (cleanMsg.length < 3) {
    throw new Error('Escreva o texto da movimentação antes de enviar.');
  }

  const files = payload.files || [];
  const apiRes = await tryApiJson<{
    ok: boolean;
    eventId: string;
    notifiedByEmail: boolean;
    demand: DemandSubmission;
  }>(`/demands/${demand.id}/admin-action`, {
    method: 'POST',
    includeAuth: true,
    includeMulherUnlock: Boolean(demand.confidential),
    body: {
      action: payload.action,
      title: payload.title?.trim() || undefined,
      message: cleanMsg,
      nextStatus: payload.nextStatus,
      requestedItems: payload.requestedItems,
      dueDate: payload.dueDate || undefined,
      notifyEmail: Boolean(payload.notifyEmail),
      ...(typeof payload.publishToDiary === 'boolean' ? { publishToDiary: payload.publishToDiary } : {}),
      ...(payload.publicSubject !== undefined ? { publicSubject: payload.publicSubject } : {}),
      ...(payload.publicDemandText !== undefined ? { publicDemandText: payload.publicDemandText } : {}),
      ...(payload.publicResolutionText !== undefined ? { publicResolutionText: payload.publicResolutionText } : {}),
      ...(payload.publicEvents !== undefined ? { publicEvents: payload.publicEvents } : {}),
    },
  });

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }

  if (apiRes.status === 'ok') {
    let updated = normalizeDemand(apiRes.data.demand);
    if (files.length > 0 && apiRes.data.eventId) {
      const withFiles = await uploadEventAttachmentsApi({
        demandId: updated.id,
        eventId: apiRes.data.eventId,
        files,
        includeAuth: true,
      });
      if (withFiles) updated = withFiles;
    }
    return { demand: updated, notifiedByEmail: Boolean(apiRes.data.notifiedByEmail) };
  }

  // Fallback local
  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === demand.id) || demand;
  const nowIso = new Date().toISOString();
  const eventId = `evt-${Date.now().toString(36)}-adm`;

  const resolvedStatus: DemandStatus =
    payload.action === 'request'
      ? 'aguardando_usuario'
      : payload.action === 'finalize'
        ? 'finalizada'
        : payload.nextStatus && payload.nextStatus !== 'finalizada'
          ? payload.nextStatus
          : 'em_analise';

  const priorEvents =
    payload.action === 'finalize'
      ? base.events.map((ev) => (ev.type === 'solicitacao' ? { ...ev, requestFulfilled: true } : ev))
      : base.events;

  const nextSeq = (priorEvents[priorEvents.length - 1]?.sequence || priorEvents.length) + 1;
  const cleanItems = payload.requestedItems?.map((s) => s.trim()).filter(Boolean);
  const title =
    payload.title?.trim() ||
    (payload.action === 'request'
      ? 'Solicitação de Documentos / Informações'
      : payload.action === 'finalize'
        ? 'Despacho Final e Conclusão'
        : 'Atualização de Tramitação');

  const adminEvent: DemandEvent = {
    id: eventId,
    sequence: nextSeq,
    type: payload.action === 'request' ? 'solicitacao' : payload.action === 'finalize' ? 'finalizacao' : 'atualizacao',
    authorRole: 'diretoria',
    authorLabel: base.confidential ? 'CAMBLU Mulher (Gestão)' : 'Diretoria CAMBLU',
    title,
    message: cleanMsg,
    requestedItems: cleanItems && cleanItems.length > 0 ? cleanItems : undefined,
    dueDate: payload.dueDate || undefined,
    requestFulfilled: payload.action === 'request' ? false : undefined,
    resultingStatus: resolvedStatus,
    notifiedByEmail: false,
    createdAt: nowIso,
  };

  const nextEvents = [...priorEvents, adminEvent];
  const nextIsPublic =
    typeof payload.publishToDiary === 'boolean' ? payload.publishToDiary : Boolean(base.isPublic);
  const nextPubDemand = nextIsPublic
    ? payload.publicDemandText?.trim() ||
      base.publicDemandText ||
      redactTextForDiary(base.message, [base.senderName, base.senderEmail])
    : base.publicDemandText || null;
  const nextPubRes = nextIsPublic
    ? payload.publicResolutionText?.trim() ||
      (payload.action === 'finalize'
        ? redactTextForDiary(cleanMsg, [base.senderName, base.senderEmail])
        : base.publicResolutionText || null)
    : base.publicResolutionText || null;

  let updated: DemandSubmission = {
    ...base,
    status: resolvedStatus,
    events: nextEvents,
    pendingRequestCount: countOpenSolicitations(nextEvents),
    closedAt: payload.action === 'finalize' ? nowIso : null,
    isPublic: nextIsPublic,
    publicDemandText: nextPubDemand,
    publicResolutionText: nextPubRes,
    publishedAt: nextIsPublic ? base.publishedAt || nowIso : null,
    updatedAt: nowIso,
  };
  upsertLocalDemand(updated);

  if (files.length > 0) {
    updated = await attachFilesToLocalEvent({
      demandId: updated.id,
      eventId,
      files,
      uploadedBy: 'diretoria',
    });
  }

  return { demand: updated, notifiedByEmail: false };
}

export async function updateDemandEventAdmin(params: {
  demand: DemandSubmission;
  eventId: string;
  title: string;
  message: string;
  dueDate?: string | null;
  requestedItems?: string[];
}): Promise<DemandSubmission> {
  const cleanTitle = params.title.trim().slice(0, 160);
  const cleanMsg = params.message.trim().slice(0, 4000);
  if (cleanTitle.length < 2 || cleanMsg.length < 2) {
    throw new Error('Informe título e descrição válidos para o evento.');
  }

  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>(
    `/demands/${params.demand.id}/events/${encodeURIComponent(params.eventId)}/update`,
    {
      method: 'POST',
      includeAuth: true,
      includeMulherUnlock: Boolean(params.demand.confidential),
      body: {
        title: cleanTitle,
        message: cleanMsg,
        ...(params.dueDate !== undefined ? { dueDate: params.dueDate } : {}),
        ...(params.requestedItems !== undefined ? { requestedItems: params.requestedItems } : {}),
      },
    },
  );

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }

  // Fallback local
  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === params.demand.id) || params.demand;
  const nowIso = new Date().toISOString();
  const nextEvents = base.events.map((ev) => {
    if (ev.id !== params.eventId) return ev;
    const nextEv: DemandEvent = { ...ev, title: cleanTitle, message: cleanMsg };
    if (params.dueDate === null || params.dueDate === '') {
      delete nextEv.dueDate;
    } else if (params.dueDate) {
      nextEv.dueDate = params.dueDate;
    }
    if (params.requestedItems !== undefined) {
      nextEv.requestedItems = params.requestedItems.length > 0 ? params.requestedItems : undefined;
    }
    return nextEv;
  });
  const updated: DemandSubmission = { ...base, events: nextEvents, updatedAt: nowIso };
  upsertLocalDemand(updated);
  return updated;
}

export async function deleteDemandEventAdmin(params: {
  demand: DemandSubmission;
  eventId: string;
}): Promise<DemandSubmission> {
  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>(
    `/demands/${params.demand.id}/events/${encodeURIComponent(params.eventId)}/delete`,
    {
      method: 'POST',
      includeAuth: true,
      includeMulherUnlock: Boolean(params.demand.confidential),
      body: {},
    },
  );

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }

  // Fallback local
  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === params.demand.id) || params.demand;
  const target = base.events.find((ev) => ev.id === params.eventId);
  if (!target) throw new Error('Evento não encontrado.');
  if (base.events.length <= 1 || target.type === 'abertura') {
    throw new Error('Não é possível excluir a autuação inicial do processo.');
  }
  const nowIso = new Date().toISOString();
  const nextEvents = base.events
    .filter((ev) => ev.id !== params.eventId)
    .map((ev, idx) => ({ ...ev, sequence: idx + 1 }));
  const hasFinalization = nextEvents.some((ev) => ev.type === 'finalizacao');
  const nextStatus: DemandStatus = base.status === 'finalizada' && !hasFinalization ? 'em_analise' : base.status;
  const updated: DemandSubmission = {
    ...base,
    status: nextStatus,
    closedAt: nextStatus === 'finalizada' ? base.closedAt || nowIso : null,
    pendingRequestCount: countOpenSolicitations(nextEvents),
    events: nextEvents,
    updatedAt: nowIso,
  };
  upsertLocalDemand(updated);
  return updated;
}

export async function mergeDemandsAdmin(params: {
  target: DemandSubmission;
  sources: DemandSubmission[];
  unifiedSubject?: string;
  unifiedTurma?: string | null;
  mergeNote?: string;
  notifyParticipants?: boolean;
}): Promise<{ demand: DemandSubmission; mergedSourceIds: string[]; notifiedCount: number }> {
  const sourceIds = params.sources.map((s) => s.id).filter((id) => id !== params.target.id);
  const apiRes = await tryApiJson<{
    ok: boolean;
    demand: DemandSubmission;
    mergedSourceIds?: string[];
    notifiedCount?: number;
  }>('/demands/merge', {
    method: 'POST',
    includeAuth: true,
    includeMulherUnlock: Boolean(params.target.confidential),
    body: {
      targetId: params.target.id,
      sourceIds,
      unifiedSubject: params.unifiedSubject?.trim() || undefined,
      unifiedTurma: params.unifiedTurma ?? undefined,
      mergeNote: params.mergeNote?.trim() || undefined,
      notifyParticipants: Boolean(params.notifyParticipants),
    },
  });

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return {
      demand: normalizeDemand(apiRes.data.demand),
      mergedSourceIds: apiRes.data.mergedSourceIds || sourceIds,
      notifiedCount: Number(apiRes.data.notifiedCount || 0),
    };
  }

  // Fallback local do modo demonstração
  const nowIso = new Date().toISOString();
  const uidSet = new Set<string>();
  if (params.target.ownerUid) uidSet.add(params.target.ownerUid);
  for (const uid of params.target.participantUids || []) uidSet.add(uid);
  const mergedProtoSet = new Set<string>(params.target.mergedProtocols || []);
  const mergedIdSet = new Set<string>(params.target.mergedSourceIds || []);

  const taggedTargetEvents = params.target.events.map((ev) => ({
    ...ev,
    sourceProtocolNumber: ev.sourceProtocolNumber || params.target.protocolNumber,
  }));
  const taggedSourceEvents = params.sources.flatMap((src) => {
    if (src.ownerUid) uidSet.add(src.ownerUid);
    for (const uid of src.participantUids || []) uidSet.add(uid);
    mergedProtoSet.add(src.protocolNumber);
    mergedIdSet.add(src.id);
    for (const p of src.mergedProtocols || []) mergedProtoSet.add(p);
    for (const sid of src.mergedSourceIds || []) mergedIdSet.add(sid);
    return src.events.map((ev) => ({
      ...ev,
      id: `${src.id}-${ev.id}`,
      sourceProtocolNumber: ev.sourceProtocolNumber || src.protocolNumber,
    }));
  });

  const auditEvent: DemandEvent = {
    id: `evt-merge-${Date.now().toString(36)}`,
    sequence: 999999,
    type: 'atualizacao',
    authorRole: 'diretoria',
    authorLabel: params.target.confidential ? 'CAMBLU Mulher (Gestão)' : 'Diretoria CAMBLU',
    title: `Unificação de Processos (${params.sources.map((s) => s.protocolNumber).join(', ')})`,
    message: params.mergeNote?.trim()
      ? params.mergeNote.trim()
      : `Demandas reunidas no protocolo ${params.target.protocolNumber}. Todos os solicitantes mantêm acesso compartilhado.`,
    createdAt: nowIso,
  };

  const combinedEvents = [...taggedTargetEvents, ...taggedSourceEvents, auditEvent]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((ev, idx) => ({ ...ev, sequence: idx + 1 }));

  const unified = normalizeDemand({
    ...params.target,
    subject: params.unifiedSubject?.trim() || params.target.subject,
    turma: params.unifiedTurma ?? params.target.turma,
    status: params.target.status === 'recebida' ? 'em_analise' : params.target.status,
    events: combinedEvents,
    participantUids: Array.from(uidSet),
    mergedProtocols: Array.from(mergedProtoSet),
    mergedSourceIds: Array.from(mergedIdSet),
    updatedAt: nowIso,
  });

  upsertLocalDemand(unified);
  for (const src of params.sources) {
    upsertLocalDemand(
      normalizeDemand({
        ...src,
        mergedIntoId: unified.id,
        mergedIntoProtocol: unified.protocolNumber,
        status: 'finalizada',
        closedAt: nowIso,
        updatedAt: nowIso,
      }),
    );
  }

  return { demand: unified, mergedSourceIds: sourceIds, notifiedCount: 0 };
}

export async function adminCreateManualDemand(
  payload: AdminCreateManualDemandPayload,
): Promise<DemandSubmission> {
  const cleanMessage = payload.message.trim();
  if (cleanMessage.length < 5) {
    throw new Error('Descreva a demanda com pelo menos 5 caracteres.');
  }

  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>('/demands/admin-create', {
    method: 'POST',
    includeAuth: true,
    includeMulherUnlock: payload.topic === 'CAMBLU Mulher',
    body: {
      ...payload,
      message: cleanMessage,
      resolutionMessage: payload.resolutionMessage?.trim() || undefined,
    },
  });

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }

  // Fallback local
  const nowIso = new Date().toISOString();
  const id = `dem-local-${Date.now().toString(36)}-${cryptoRandomToken(4)}`;
  const protocolNumber = nextLocalProtocolNumber();
  const isAnon = Boolean(payload.anonymous) || (!payload.senderName?.trim() && !payload.senderEmail?.trim());
  const cleanName = isAnon ? null : payload.senderName?.trim() || null;
  const cleanEmail = isAnon ? null : payload.senderEmail?.trim() || null;
  const confidential = payload.topic === 'CAMBLU Mulher';

  const events: DemandEvent[] = [
    {
      id: `evt-${Date.now().toString(36)}-m1`,
      sequence: 1,
      type: 'abertura',
      authorRole: 'diretoria',
      authorLabel: confidential ? 'CAMBLU Mulher (Registro Interno)' : 'Diretoria CAMBLU (Registro Manual)',
      title: 'Autuação Manual pela Gestão',
      message: cleanMessage,
      resultingStatus: payload.status === 'finalizada' ? 'em_analise' : payload.status,
      createdAt: nowIso,
    },
  ];

  const cleanResolution = payload.resolutionMessage?.trim() || '';
  if (payload.status === 'finalizada') {
    events.push({
      id: `evt-${Date.now().toString(36)}-m2`,
      sequence: 2,
      type: 'finalizacao',
      authorRole: 'diretoria',
      authorLabel: confidential ? 'CAMBLU Mulher (Gestão)' : 'Diretoria CAMBLU',
      title: 'Demanda resolvida',
      message: cleanResolution || 'Demanda registrada como resolvida pela gestão do CAMBLU.',
      resultingStatus: 'finalizada',
      createdAt: nowIso,
    });
  }

  const publish = Boolean(payload.isPublic);
  const created = normalizeDemand({
    id,
    protocolNumber,
    topic: payload.topic,
    subject: payload.subject?.trim() || undefined,
    status: payload.status,
    trackingMode: 'anonymous',
    ownerUid: null,
    senderName: cleanName,
    senderEmail: cleanEmail,
    turma: payload.turma?.trim() || null,
    anonymous: isAnon,
    confidential,
    userAllowsPublic: publish,
    isPublic: publish,
    publicDemandText: publish
      ? payload.publicDemandText?.trim() || redactTextForDiary(cleanMessage, [cleanName, cleanEmail])
      : null,
    publicResolutionText: publish
      ? payload.publicResolutionText?.trim() ||
        (payload.status === 'finalizada'
          ? redactTextForDiary(cleanResolution || 'Demanda resolvida pela gestão do CAMBLU.', [cleanName, cleanEmail])
          : null)
      : null,
    publishedAt: publish ? nowIso : null,
    message: cleanMessage,
    events,
    pendingRequestCount: 0,
    revisionCount: 0,
    evaluation: null,
    dispatchedEmail: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    closedAt: payload.status === 'finalizada' ? nowIso : null,
  });

  upsertLocalDemand(created);
  return created;
}

export async function updateDemandDiaryPublication(params: {
  demand: DemandSubmission;
  isPublic: boolean;
  publicSubject?: string | null;
  publicDemandText?: string;
  publicResolutionText?: string | null;
  publicEvents?: PublicDiaryEvent[];
}): Promise<DemandSubmission> {
  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>(
    `/demands/${params.demand.id}/diary`,
    {
      method: 'POST',
      includeAuth: true,
      includeMulherUnlock: Boolean(params.demand.confidential),
      body: {
        isPublic: params.isPublic,
        publicSubject: params.publicSubject,
        publicDemandText: params.publicDemandText,
        publicResolutionText: params.publicResolutionText,
        publicEvents: params.publicEvents,
      },
    },
  );

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }

  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === params.demand.id) || params.demand;
  const nowIso = new Date().toISOString();
  const nextPubDemand =
    params.publicDemandText?.trim() ||
    base.publicDemandText ||
    redactTextForDiary(base.message, [base.senderName, base.senderEmail]);
  const nextPubRes =
    params.publicResolutionText === null
      ? null
      : params.publicResolutionText !== undefined
        ? params.publicResolutionText.trim() || null
        : base.publicResolutionText || null;

  const updated: DemandSubmission = {
    ...base,
    isPublic: params.isPublic,
    publicSubject: params.isPublic
      ? params.publicSubject ?? base.publicSubject ?? null
      : base.publicSubject ?? null,
    publicDemandText: params.isPublic ? nextPubDemand : base.publicDemandText || null,
    publicResolutionText: params.isPublic ? nextPubRes : base.publicResolutionText || null,
    ...(params.isPublic && params.publicEvents
      ? { publicEvents: params.publicEvents }
      : {}),
    publishedAt: params.isPublic ? base.publishedAt || nowIso : null,
    updatedAt: nowIso,
  };
  upsertLocalDemand(updated);
  return updated;
}

export async function updateDemandPublicConsent(params: {
  demand: DemandSubmission;
  userAllowsPublic: boolean;
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<DemandSubmission> {
  const apiRes = await tryApiJson<{ ok: boolean; demand: DemandSubmission }>(
    `/demands/${params.demand.id}/public-consent`,
    {
      method: 'POST',
      includeAuth: params.includeAuth,
      body: {
        userAllowsPublic: params.userAllowsPublic,
        ...(params.creds ? { protocolNumber: params.creds.protocolNumber, accessKey: params.creds.accessKey } : {}),
      },
    },
  );

  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return normalizeDemand(apiRes.data.demand);
  }

  const localList = readLocalDemands();
  const base = localList.find((d) => d.id === params.demand.id) || params.demand;
  const updated: DemandSubmission = {
    ...base,
    userAllowsPublic: params.userAllowsPublic,
    updatedAt: new Date().toISOString(),
  };
  upsertLocalDemand(updated);
  return updated;
}

function isSafeAttachmentDownloadUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/^data:(application\/pdf|image\/(png|jpeg|webp));base64,/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'blob:';
  } catch {
    return false;
  }
}

export async function fetchDemandAttachmentBlob(params: {
  demandId: string;
  attachment: DemandAttachment;
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<Blob> {
  if (params.attachment.downloadUrl) {
    if (!isSafeAttachmentDownloadUrl(params.attachment.downloadUrl)) {
      throw new Error(`Endereço inválido para o anexo "${params.attachment.fileName}".`);
    }
    const res = await fetch(params.attachment.downloadUrl);
    if (!res.ok) throw new Error(`Falha ao carregar "${params.attachment.fileName}".`);
    return res.blob();
  }

  const baseHeaders = params.includeAuth ? await getAuthHeaders() : { 'Content-Type': 'application/json' };
  const unlockToken = params.includeAuth ? readMulherUnlockToken() : null;
  const headers: Record<string, string> = unlockToken
    ? { ...baseHeaders, 'X-Mulher-Unlock-Token': unlockToken }
    : baseHeaders;
  const res = await fetch(
    `${API_BASE_URL}/demands/${encodeURIComponent(params.demandId)}/attachments/${encodeURIComponent(params.attachment.id)}/download`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(
        params.creds
          ? { protocolNumber: params.creds.protocolNumber, accessKey: params.creds.accessKey }
          : {},
      ),
    },
  );

  if (!res.ok) {
    const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errPayload.error || `Não foi possível baixar "${params.attachment.fileName}".`);
  }

  return res.blob();
}

export async function openDemandAttachment(params: {
  demandId: string;
  attachment: DemandAttachment;
  creds?: AnonymousCredentials;
  includeAuth: boolean;
}): Promise<void> {
  const blob = await fetchDemandAttachmentBlob(params);
  triggerBlobOpen(blob, params.attachment.fileName);
}

// ============================================================================
// PIN de 6 dígitos do CAMBLU Mulher (/back) + Recuperação via camblufurb@gmail.com
// ============================================================================
const LOCAL_MULHER_PIN_KEY = 'camblu.eproc.mulherPin.v1';

interface LocalMulherPinRecord {
  pinHash: string;
  recoveryCodeHash?: string;
  recoveryExpiresAt?: string;
}

function readLocalMulherPin(): LocalMulherPinRecord | null {
  return readEphemeralValue<LocalMulherPinRecord>(LOCAL_MULHER_PIN_KEY) ?? null;
}

function writeLocalMulherPin(rec: LocalMulherPinRecord) {
  writeEphemeralValue(LOCAL_MULHER_PIN_KEY, rec);
}

async function hashPinClient(pin: string): Promise<string> {
  return hashAccessKeyClient('CAMBLU-MULHER-PIN', pin);
}

export async function fetchConfidentialDemandsAdmin(): Promise<DemandSubmission[]> {
  const apiRes = await tryApiJson<{ ok: boolean; demands: DemandSubmission[] }>('/demands/confidential/list', {
    method: 'GET',
    includeAuth: true,
    includeMulherUnlock: true,
  });
  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  if (apiRes.status === 'ok') {
    return (apiRes.data.demands || []).map((d) => normalizeDemand(d));
  }
  return readLocalDemands().filter((d) => d.confidential);
}

export async function getCambluMulherPinStatus(): Promise<{ configured: boolean }> {
  const apiRes = await tryApiJson<{ ok: boolean; configured: boolean }>('/demands/mulher-pin/status', {
    method: 'GET',
    includeAuth: true,
  });
  if (apiRes.status === 'ok') {
    return { configured: Boolean(apiRes.data.configured) };
  }
  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }
  const local = readLocalMulherPin();
  return { configured: Boolean(local?.pinHash) };
}

export async function setupCambluMulherPin(params: {
  pin: string;
  currentPin?: string;
}): Promise<void> {
  const cleanPin = params.pin.trim();
  if (!/^\d{6}$/.test(cleanPin)) {
    throw new Error('O PIN deve ter exatamente 6 dígitos numéricos.');
  }

  const apiRes = await tryApiJson<{ ok: boolean; unlockToken?: string }>('/demands/mulher-pin/setup', {
    method: 'POST',
    includeAuth: true,
    body: {
      pin: cleanPin,
      ...(params.currentPin ? { currentPin: params.currentPin.trim() } : {}),
    },
  });
  if (apiRes.status === 'ok') {
    if (apiRes.data.unlockToken) saveMulherUnlockToken(apiRes.data.unlockToken);
    return;
  }
  if (apiRes.status === 'http_error') throw new Error(apiRes.message);

  const local = readLocalMulherPin();
  if (local?.pinHash) {
    const curHash = await hashPinClient((params.currentPin || '').trim());
    if (curHash !== local.pinHash) {
      throw new Error('PIN atual incorreto.');
    }
  }
  writeLocalMulherPin({ pinHash: await hashPinClient(cleanPin) });
}

export async function verifyCambluMulherPin(pin: string): Promise<boolean> {
  const cleanPin = pin.trim();
  if (!/^\d{6}$/.test(cleanPin)) {
    throw new Error('Informe um PIN de 6 dígitos numéricos.');
  }

  const apiRes = await tryApiJson<{ ok: boolean; verified: boolean; unlockToken?: string }>('/demands/mulher-pin/verify', {
    method: 'POST',
    includeAuth: true,
    body: { pin: cleanPin },
  });
  if (apiRes.status === 'ok') {
    if (apiRes.data.verified && apiRes.data.unlockToken) {
      saveMulherUnlockToken(apiRes.data.unlockToken);
    }
    return Boolean(apiRes.data.verified);
  }
  if (apiRes.status === 'http_error') throw new Error(apiRes.message);

  const local = readLocalMulherPin();
  if (!local?.pinHash) {
    throw new Error('Nenhum PIN cadastrado ainda.');
  }
  const candidateHash = await hashPinClient(cleanPin);
  if (candidateHash !== local.pinHash) {
    throw new Error('PIN incorreto.');
  }
  return true;
}

export async function requestCambluMulherPinRecovery(): Promise<{
  sentTo: string;
  demoRecoveryCode?: string;
}> {
  const apiRes = await tryApiJson<{ ok: boolean; sentTo: string }>('/demands/mulher-pin/recover', {
    method: 'POST',
    includeAuth: true,
    body: {},
  });
  if (apiRes.status === 'ok') {
    return { sentTo: apiRes.data.sentTo };
  }
  if (apiRes.status === 'http_error') {
    throw new Error(apiRes.message);
  }

  const demoCode = String(cryptoRandomInt(100000, 1000000));
  const local = readLocalMulherPin() || { pinHash: '' };
  writeLocalMulherPin({
    ...local,
    recoveryCodeHash: await hashPinClient(demoCode),
    recoveryExpiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  });
  return { sentTo: 'camblufurb@gmail.com', demoRecoveryCode: demoCode };
}

export async function resetCambluMulherPinWithCode(params: {
  recoveryCode: string;
  newPin: string;
}): Promise<void> {
  const cleanCode = params.recoveryCode.trim();
  const cleanPin = params.newPin.trim();
  if (!/^\d{6}$/.test(cleanCode) || !/^\d{6}$/.test(cleanPin)) {
    throw new Error('Informe o código de 6 dígitos e o novo PIN de 6 dígitos.');
  }

  const apiRes = await tryApiJson<{ ok: boolean; unlockToken?: string }>('/demands/mulher-pin/reset', {
    method: 'POST',
    includeAuth: true,
    body: { recoveryCode: cleanCode, newPin: cleanPin },
  });
  if (apiRes.status === 'ok') {
    if (apiRes.data.unlockToken) saveMulherUnlockToken(apiRes.data.unlockToken);
    return;
  }
  if (apiRes.status === 'http_error') throw new Error(apiRes.message);

  const local = readLocalMulherPin();
  if (!local?.recoveryCodeHash || !local.recoveryExpiresAt) {
    throw new Error('Solicite um código de recuperação primeiro.');
  }
  if (new Date(local.recoveryExpiresAt).getTime() < Date.now()) {
    throw new Error('Código de recuperação expirado.');
  }
  if ((await hashPinClient(cleanCode)) !== local.recoveryCodeHash) {
    throw new Error('Código de recuperação inválido.');
  }
  writeLocalMulherPin({ pinHash: await hashPinClient(cleanPin) });
}

export async function redactDiaryTextsWithAi(params: {
  subject?: string;
  demandText: string;
  resolutionText: string;
  events?: Array<{
    id?: string;
    sequence?: number;
    type?: string;
    title?: string;
    message?: string;
    authorRole?: string;
    authorLabel?: string;
    requestedItems?: string[];
    dueDate?: string;
    resultingStatus?: string;
    createdAt?: string;
  }>;
  knownNames?: Array<string | null | undefined>;
}): Promise<{
  redactedSubject: string | null;
  redactedDemandText: string;
  redactedResolutionText: string;
  redactedEvents: PublicDiaryEvent[];
  usedAi: boolean;
}> {
  const cleanKnown = (params.knownNames || []).map((s) => String(s || '').trim()).filter(Boolean);
  const cleanEvents = (params.events || []).slice(0, 40).map((ev, idx) => ({
    id: ev.id || `pub-ev-${idx + 1}`,
    sequence: ev.sequence ?? idx + 1,
    type: ev.type || 'atualizacao',
    title: ev.title || '',
    message: (ev.message || '').slice(0, 2500),
    authorRole: ev.authorRole || 'solicitante',
    authorLabel: ev.authorLabel || '',
    requestedItems: ev.requestedItems,
    dueDate: ev.dueDate,
    resultingStatus: ev.resultingStatus,
    createdAt: ev.createdAt || new Date().toISOString(),
  }));

  const apiRes = await tryApiJson<{
    ok: boolean;
    redactedSubject?: string | null;
    redactedDemandText: string;
    redactedResolutionText: string;
    redactedEvents?: PublicDiaryEvent[];
    usedAi: boolean;
  }>('/demands/redact-ai', {
    method: 'POST',
    includeAuth: true,
    body: {
      subject: params.subject || '',
      demandText: params.demandText,
      resolutionText: params.resolutionText,
      events: cleanEvents,
      knownNames: cleanKnown,
    },
  });

  if (apiRes.status === 'ok') {
    return {
      redactedSubject: apiRes.data.redactedSubject ?? null,
      redactedDemandText: apiRes.data.redactedDemandText,
      redactedResolutionText: apiRes.data.redactedResolutionText,
      redactedEvents: Array.isArray(apiRes.data.redactedEvents) ? apiRes.data.redactedEvents : [],
      usedAi: Boolean(apiRes.data.usedAi),
    };
  }

  const autosFallback = cleanEvents
    .map((ev) => `#${ev.sequence} (${ev.title || ev.type}): ${ev.message}`.trim())
    .join(' | ');
  const fallbackDemand = [
    params.subject ? `Assunto: ${params.subject}.` : '',
    params.demandText,
    autosFallback ? `Autos do processo: ${autosFallback}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const redactedEvents: PublicDiaryEvent[] = cleanEvents.map((ev) => ({
    id: ev.id,
    sequence: ev.sequence,
    type: ev.type as PublicDiaryEvent['type'],
    authorRole: ev.authorRole as PublicDiaryEvent['authorRole'],
    authorLabel:
      ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
        ? ev.authorLabel || 'Diretoria CAMBLU'
        : '[REDACTED]',
    title: redactTextForDiary(ev.title, cleanKnown),
    message: redactTextForDiary(ev.message, cleanKnown),
    ...(ev.requestedItems && ev.requestedItems.length > 0
      ? { requestedItems: ev.requestedItems.map((item) => redactTextForDiary(item, cleanKnown)) }
      : {}),
    ...(ev.dueDate ? { dueDate: ev.dueDate } : {}),
    ...(ev.resultingStatus ? { resultingStatus: ev.resultingStatus as PublicDiaryEvent['resultingStatus'] } : {}),
    createdAt: ev.createdAt,
  }));

  return {
    redactedSubject: params.subject ? redactTextForDiary(params.subject, cleanKnown) : null,
    redactedDemandText: redactTextForDiary(fallbackDemand, cleanKnown),
    redactedResolutionText: redactTextForDiary(params.resolutionText, cleanKnown),
    redactedEvents,
    usedAi: false,
  };
}

function triggerBlobOpen(blob: Blob, fileName: string) {
  const objectUrl = URL.createObjectURL(blob);
  const win = window.open(objectUrl, '_blank');
  if (win) {
    win.opener = null;
  } else {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
