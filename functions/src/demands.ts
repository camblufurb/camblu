import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type ServerDemandTopic =
  | 'Demanda de turma'
  | 'Demanda pessoal'
  | 'Dúvida'
  | 'Reclamação'
  | 'CAMBLU Mulher';

export type ServerDemandStatus =
  | 'recebida'
  | 'em_analise'
  | 'aguardando_usuario'
  | 'respondida_usuario'
  | 'em_revisao'
  | 'finalizada';

export type ServerDemandEventType =
  | 'abertura'
  | 'atualizacao'
  | 'solicitacao'
  | 'resposta_usuario'
  | 'finalizacao'
  | 'revisao'
  | 'avaliacao';

export type ServerDemandAuthorRole = 'solicitante' | 'diretoria' | 'sistema';

export interface ServerDemandAttachment {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storagePath: string;
  uploadedAt: string;
  uploadedBy: ServerDemandAuthorRole;
}

export interface ServerDemandEvent {
  id: string;
  sequence: number;
  type: ServerDemandEventType;
  authorRole: ServerDemandAuthorRole;
  authorLabel: string;
  title: string;
  message: string;
  attachments?: ServerDemandAttachment[];
  requestedItems?: string[];
  dueDate?: string;
  requestFulfilled?: boolean;
  inReplyToEventId?: string;
  resultingStatus?: ServerDemandStatus;
  notifiedByEmail?: boolean;
  sourceProtocolNumber?: string;
  createdAt: string;
}

export interface ServerDemandEvaluation {
  rating: number;
  comment?: string;
  submittedAt: string;
}

export interface ServerDemandDoc {
  id: string;
  protocolNumber: string;
  accessKeyHash?: string | null;
  accessKey?: string | null;
  topic: ServerDemandTopic;
  subject?: string | null;
  status: ServerDemandStatus;
  trackingMode: 'account' | 'anonymous';
  ownerUid?: string | null;
  senderName?: string | null;
  senderEmail?: string | null;
  turma?: string | null;
  anonymous: boolean;
  confidential: boolean;
  userAllowsPublic?: boolean;
  isPublic?: boolean;
  publicDemandText?: string | null;
  publicResolutionText?: string | null;
  publishedAt?: string | null;
  message: string;
  events: ServerDemandEvent[];
  pendingRequestCount: number;
  revisionCount: number;
  evaluation?: ServerDemandEvaluation | null;
  dispatchedEmail: boolean;
  participantUids?: string[];
  participantEmails?: string[];
  mergedProtocols?: string[];
  mergedSourceIds?: string[];
  mergedAccessCredentials?: Array<{ protocolNumber: string; accessKeyHash: string }>;
  mergedIntoId?: string | null;
  mergedIntoProtocol?: string | null;
  sharedWithViewer?: boolean;
  publicSubject?: string | null;
  publicEvents?: ServerPublicDiaryEvent[];
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
}

export interface ServerPublicDiaryEvent {
  id: string;
  sequence: number;
  type: ServerDemandEventType;
  authorRole: ServerDemandAuthorRole;
  authorLabel: string;
  title: string;
  message: string;
  requestedItems?: string[];
  dueDate?: string;
  resultingStatus?: ServerDemandStatus;
  createdAt: string;
}

export interface ServerPublicDiaryEntry {
  id: string;
  protocolNumber: string;
  topic: ServerDemandTopic;
  subject?: string | null;
  turma?: string | null;
  status: ServerDemandStatus;
  publicDemandText: string;
  publicResolutionText?: string | null;
  events?: ServerPublicDiaryEvent[];
  mergedProtocols?: string[];
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string | null;
}

export const VALID_DEMAND_TOPICS: readonly ServerDemandTopic[] = [
  'Demanda de turma',
  'Demanda pessoal',
  'Dúvida',
  'Reclamação',
  'CAMBLU Mulher',
];

export const VALID_DEMAND_STATUSES: readonly ServerDemandStatus[] = [
  'recebida',
  'em_analise',
  'aguardando_usuario',
  'respondida_usuario',
  'em_revisao',
  'finalizada',
];

export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_ATTACHMENTS_PER_EVENT = 3;
export const MAX_TOTAL_ATTACHMENTS_PER_DEMAND = 15;

const ACCESS_KEY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function formatProtocolNumber(year: number, seq: number): string {
  const safeYear = Number.isFinite(year) ? Math.trunc(year) : new Date().getFullYear();
  const safeSeq = Math.max(1, Math.trunc(seq));
  return `CAMBLU-${safeYear}-${String(safeSeq).padStart(4, '0')}`;
}

export function normalizeProtocolNumber(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .slice(0, 40);
}

export function normalizeAccessKey(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12);
  if (cleaned.length <= 4) return cleaned;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
}

export function generateAccessKeyServer(): string {
  const bytes = randomBytes(8);
  let chars = '';
  for (let i = 0; i < 8; i += 1) {
    chars += ACCESS_KEY_ALPHABET[bytes[i] % ACCESS_KEY_ALPHABET.length];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

export function hashAccessKeyServer(protocolNumber: string, accessKey: string): string {
  const normalizedProto = normalizeProtocolNumber(protocolNumber);
  const normalizedKey = normalizeAccessKey(accessKey);
  return createHash('sha256')
    .update(`camblu-eproc:v1:${normalizedProto}:${normalizedKey}`)
    .digest('hex');
}

export function verifyAccessKeyServer(
  protocolNumber: string,
  accessKey: string,
  storedHash: string | null | undefined,
): boolean {
  if (!storedHash || typeof storedHash !== 'string' || storedHash.length !== 64) {
    return false;
  }
  const normalizedKey = normalizeAccessKey(accessKey);
  if (normalizedKey.length < 9) return false;
  const candidateHash = hashAccessKeyServer(protocolNumber, normalizedKey);
  try {
    const a = Buffer.from(candidateHash, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function sanitizeAttachmentFileName(rawName: unknown): string {
  const base = String(rawName || 'anexo')
    .replace(/^.*[\\/]/, '')
    .replace(/[\r\n\0]+/g, '')
    .replace(/[^a-zA-Z0-9._\- ()]/g, '_')
    .trim()
    .slice(0, 120);
  return base || 'anexo';
}

export function verifyFileMagicBytes(buffer: Buffer, contentType: string): boolean {
  if (!buffer || buffer.length < 4) return false;
  switch (contentType) {
    case 'application/pdf':
      return buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    case 'image/png':
      return (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case 'image/jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    default:
      return false;
  }
}

export function coerceServerIso(value: unknown, fallback?: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    const c = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof c.toDate === 'function') {
      try {
        return c.toDate().toISOString();
      } catch {
        // ignore
      }
    }
    const secs = typeof c.seconds === 'number' ? c.seconds : c._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      return new Date(secs * 1000).toISOString();
    }
  }
  return fallback || new Date().toISOString();
}

export function normalizeStoredDemand(id: string, raw: Record<string, unknown>): ServerDemandDoc {
  const createdAt = coerceServerIso(raw.createdAt);
  const topic: ServerDemandTopic = VALID_DEMAND_TOPICS.includes(raw.topic as ServerDemandTopic)
    ? (raw.topic as ServerDemandTopic)
    : 'Demanda pessoal';
  const anonymous = Boolean(raw.anonymous);
  const confidential = typeof raw.confidential === 'boolean' ? raw.confidential : topic === 'CAMBLU Mulher';
  const trackingMode: 'account' | 'anonymous' =
    raw.trackingMode === 'account' || (!anonymous && typeof raw.ownerUid === 'string' && raw.ownerUid.length > 0)
      ? 'account'
      : 'anonymous';
  const protocolNumber =
    typeof raw.protocolNumber === 'string' && raw.protocolNumber.trim()
      ? normalizeProtocolNumber(raw.protocolNumber)
      : `CAMBLU-LEG-${id.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase().padStart(4, '0')}`;

  const rawEvents = Array.isArray(raw.events) ? (raw.events as ServerDemandEvent[]) : [];
  const events: ServerDemandEvent[] =
    rawEvents.length > 0
      ? rawEvents
          .map((ev, idx) => ({
            ...ev,
            id: ev.id || `evt-${idx + 1}`,
            sequence: typeof ev.sequence === 'number' && ev.sequence > 0 ? ev.sequence : idx + 1,
            createdAt: coerceServerIso(ev.createdAt, createdAt),
          }))
          .sort((a, b) => a.sequence - b.sequence)
      : [
          {
            id: `evt-init-${id}`,
            sequence: 1,
            type: 'abertura',
            authorRole: 'solicitante',
            authorLabel: anonymous
              ? 'Solicitante (Anônimo)'
              : String(raw.senderName || raw.senderEmail || 'Solicitante'),
            title: confidential ? 'Autuação Sigilosa — CAMBLU Mulher' : 'Autuação da Demanda',
            message: String(raw.message || ''),
            resultingStatus: 'recebida',
            createdAt,
          },
        ];

  const status: ServerDemandStatus = VALID_DEMAND_STATUSES.includes(raw.status as ServerDemandStatus)
    ? (raw.status as ServerDemandStatus)
    : 'recebida';
  const lastEventAt = events[events.length - 1]?.createdAt || createdAt;
  const updatedAt = raw.updatedAt ? coerceServerIso(raw.updatedAt, lastEventAt) : lastEventAt;
  const pendingRequestCount = events.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled).length;
  const revisionCount =
    typeof raw.revisionCount === 'number'
      ? raw.revisionCount
      : events.filter((ev) => ev.type === 'revisao').length;

  const rawEval = raw.evaluation as Partial<ServerDemandEvaluation> | null | undefined;
  const evaluation: ServerDemandEvaluation | null =
    rawEval && typeof rawEval.rating === 'number'
      ? {
          rating: Math.min(5, Math.max(1, Math.round(rawEval.rating))),
          comment: typeof rawEval.comment === 'string' && rawEval.comment.trim() ? rawEval.comment.trim() : undefined,
          submittedAt: coerceServerIso(rawEval.submittedAt, updatedAt),
        }
      : null;

  return {
    id,
    protocolNumber,
    accessKeyHash: typeof raw.accessKeyHash === 'string' ? raw.accessKeyHash : null,
    accessKey: typeof raw.accessKey === 'string' && raw.accessKey.trim() ? raw.accessKey.trim() : null,
    topic,
    subject: typeof raw.subject === 'string' && raw.subject.trim() ? raw.subject.trim() : null,
    status,
    trackingMode,
    ownerUid: trackingMode === 'account' && typeof raw.ownerUid === 'string' ? raw.ownerUid : null,
    senderName: anonymous ? null : typeof raw.senderName === 'string' ? raw.senderName : null,
    senderEmail: anonymous ? null : typeof raw.senderEmail === 'string' ? raw.senderEmail : null,
    turma: typeof raw.turma === 'string' && raw.turma.trim() ? raw.turma.trim() : null,
    anonymous,
    confidential,
    userAllowsPublic: Boolean(raw.userAllowsPublic),
    isPublic: Boolean(raw.isPublic),
    publicDemandText: typeof raw.publicDemandText === 'string' && raw.publicDemandText.trim() ? raw.publicDemandText.trim() : null,
    publicResolutionText:
      typeof raw.publicResolutionText === 'string' && raw.publicResolutionText.trim()
        ? raw.publicResolutionText.trim()
        : null,
    publishedAt: raw.publishedAt ? coerceServerIso(raw.publishedAt) : null,
    message: String(raw.message || events[0]?.message || ''),
    events,
    pendingRequestCount,
    revisionCount,
    evaluation,
    dispatchedEmail: Boolean(raw.dispatchedEmail),
    ...(Array.isArray(raw.participantUids) && raw.participantUids.length > 0
      ? { participantUids: raw.participantUids.map((u) => String(u)).filter(Boolean) }
      : {}),
    ...(Array.isArray(raw.participantEmails) && raw.participantEmails.length > 0
      ? { participantEmails: raw.participantEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean) }
      : {}),
    ...(Array.isArray(raw.mergedProtocols) && raw.mergedProtocols.length > 0
      ? { mergedProtocols: raw.mergedProtocols.map((p) => String(p)).filter(Boolean) }
      : {}),
    ...(Array.isArray(raw.mergedSourceIds) && raw.mergedSourceIds.length > 0
      ? { mergedSourceIds: raw.mergedSourceIds.map((idVal) => String(idVal)).filter(Boolean) }
      : {}),
    ...(Array.isArray(raw.mergedAccessCredentials) && raw.mergedAccessCredentials.length > 0
      ? {
          mergedAccessCredentials: (raw.mergedAccessCredentials as Array<{ protocolNumber?: unknown; accessKeyHash?: unknown }>)
            .filter((c) => typeof c?.protocolNumber === 'string' && typeof c?.accessKeyHash === 'string')
            .map((c) => ({
              protocolNumber: normalizeProtocolNumber(c.protocolNumber),
              accessKeyHash: String(c.accessKeyHash),
            })),
        }
      : {}),
    ...(typeof raw.mergedIntoId === 'string' && raw.mergedIntoId ? { mergedIntoId: raw.mergedIntoId } : {}),
    ...(typeof raw.mergedIntoProtocol === 'string' && raw.mergedIntoProtocol
      ? { mergedIntoProtocol: raw.mergedIntoProtocol }
      : {}),
    createdAt,
    updatedAt,
    closedAt: raw.closedAt ? coerceServerIso(raw.closedAt) : status === 'finalizada' ? updatedAt : null,
  };
}

const GENERIC_AUTHOR_LABELS = new Set([
  'solicitante',
  'solicitante (anônimo)',
  'diretoria camblu',
  'diretoria camblu (registro manual)',
  'camblu mulher (gestão)',
  'camblu mulher (registro interno)',
  '[redacted]',
]);

export function sanitizeDemandForClient(
  doc: ServerDemandDoc,
  viewerRole: 'admin' | 'requester' = 'admin',
): Omit<ServerDemandDoc, 'accessKeyHash' | 'mergedAccessCredentials'> {
  const {
    accessKeyHash: _hidden,
    accessKey: storedAccessKey,
    mergedAccessCredentials: _hiddenCreds,
    participantEmails,
    participantUids,
    ...rest
  } = doc;

  if (viewerRole === 'admin') {
    return {
      ...rest,
      ...(storedAccessKey ? { accessKey: storedAccessKey } : {}),
      ...(participantUids ? { participantUids } : {}),
      ...(participantEmails ? { participantEmails } : {}),
    };
  }

  const isUnified = Boolean(
    (doc.mergedProtocols && doc.mergedProtocols.length > 0) ||
      (participantUids && participantUids.length > 1),
  );

  if (!isUnified) {
    return {
      ...rest,
      events: doc.events.map((ev) => ({
        ...ev,
        authorLabel:
          ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
            ? ev.authorLabel
            : '[REDACTED]',
      })),
    };
  }

  // Em processos unificados, usuários veem todo o conteúdo, exceto nomes e identificações ([REDACTED])
  const knownIdentifiers = Array.from(
    new Set(
      [
        doc.senderName,
        doc.senderEmail,
        ...(participantEmails || []),
        ...doc.events
          .filter((ev) => ev.authorRole === 'solicitante')
          .map((ev) => ev.authorLabel)
          .filter((lbl) => !GENERIC_AUTHOR_LABELS.has(lbl.trim().toLowerCase())),
      ]
        .map((v) => String(v || '').trim())
        .filter((v) => v.length >= 3),
    ),
  );

  return {
    ...rest,
    ownerUid: null,
    sharedWithViewer: true,
    senderName: doc.anonymous ? null : '[REDACTED]',
    senderEmail: null,
    subject: doc.subject ? redactServerText(doc.subject, knownIdentifiers) : null,
    message: redactServerText(doc.message, knownIdentifiers),
    events: doc.events.map((ev) => ({
      ...ev,
      authorLabel:
        ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
          ? ev.authorLabel
          : '[REDACTED]',
      title: redactServerText(ev.title, knownIdentifiers),
      message: redactServerText(ev.message, knownIdentifiers),
    })),
  };
}

export function countAttachmentsInEvents(events: ServerDemandEvent[]): number {
  return events.reduce((acc, ev) => acc + (ev.attachments?.length || 0), 0);
}

function escapeRegExpServer(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PROTECTED_INSTITUTION_TERMS_SERVER = new Set([
  'camblu',
  'furb',
  'dce',
  'reitoria',
  'pro-reitoria',
  'coordenacao',
  'colegiado',
  'departamento',
  'diretoria',
  'ouvidoria',
  'secimed',
  'aaarih',
  'ifmsa',
  'hospital',
  'universidade',
  'centro',
  'academico',
  'medicina',
  'blumenau',
  'gestao',
  'instituicao',
  'curso',
  'conselho',
  'secretaria',
  'comissao',
]);

function normalizeInstitutionTermServer(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function redactServerText(
  rawText: string,
  knownNamesOrEmails: Array<string | null | undefined> = [],
): string {
  let out = String(rawText || '').trim();
  if (!out) return '';
  out = out.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED]');
  out = out.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[REDACTED]');
  out = out.replace(/(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?(?:9?\d{4}[-.\s]?\d{4})\b/g, '[REDACTED]');
  out = out.replace(/\b(?:R\.?G\.?|Matr[íi]cula|RA)\s*[:#º°]?\s*[A-Za-z0-9.-]{5,14}\b/gi, '[REDACTED]');
  out = out.replace(/\b\d{5}-\d{3}\b/g, '[REDACTED]');
  out = out.replace(/(^|[\s(])@[a-zA-Z0-9._]{3,30}\b/g, '$1[REDACTED]');
  for (const candidate of knownNamesOrEmails) {
    const clean = String(candidate || '').trim();
    if (clean.length < 3) continue;
    if (!PROTECTED_INSTITUTION_TERMS_SERVER.has(normalizeInstitutionTermServer(clean))) {
      out = out.replace(new RegExp(escapeRegExpServer(clean), 'gi'), '[REDACTED]');
    }
    for (const part of clean.split(/\s+/)) {
      if (part.length >= 4 && !PROTECTED_INSTITUTION_TERMS_SERVER.has(normalizeInstitutionTermServer(part))) {
        out = out.replace(new RegExp(`\\b${escapeRegExpServer(part)}\\b`, 'gi'), '[REDACTED]');
      }
    }
  }
  return out;
}

export function buildServerPublicDiaryEntry(doc: ServerDemandDoc): ServerPublicDiaryEntry {
  const knownIdentifiers = Array.from(
    new Set(
      [
        doc.senderName,
        doc.senderEmail,
        ...(doc.participantEmails || []),
        ...doc.events
          .filter((ev) => ev.authorRole !== 'diretoria' && ev.authorRole !== 'sistema')
          .map((ev) => ev.authorLabel)
          .filter((lbl) => !GENERIC_AUTHOR_LABELS.has(lbl.trim().toLowerCase())),
      ]
        .map((v) => String(v || '').trim())
        .filter((v) => v.length >= 3),
    ),
  );

  const latestFinal = [...doc.events].reverse().find((ev) => ev.type === 'finalizacao');
  const publicDemandText =
    doc.publicDemandText?.trim() || redactServerText(doc.message, knownIdentifiers);
  const publicResolutionText =
    doc.publicResolutionText !== undefined
      ? doc.publicResolutionText
      : latestFinal
        ? redactServerText(latestFinal.message, knownIdentifiers)
        : null;

  const sourceEvents =
    Array.isArray(doc.publicEvents) && doc.publicEvents.length > 0 ? doc.publicEvents : doc.events;

  const publicEvents: ServerPublicDiaryEvent[] = sourceEvents.map((ev, idx) => ({
    id: ev.id,
    sequence: ev.sequence || idx + 1,
    type: ev.type,
    authorRole: ev.authorRole,
    authorLabel:
      ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
        ? ev.authorLabel
        : '[REDACTED]',
    title: redactServerText(ev.title, knownIdentifiers),
    message: redactServerText(ev.message, knownIdentifiers),
    ...(Array.isArray(ev.requestedItems) && ev.requestedItems.length > 0
      ? { requestedItems: ev.requestedItems.map((item) => redactServerText(item, knownIdentifiers)) }
      : {}),
    ...(ev.dueDate ? { dueDate: ev.dueDate } : {}),
    ...(ev.resultingStatus ? { resultingStatus: ev.resultingStatus } : {}),
    createdAt: ev.createdAt,
  }));

  const resolvedSubject = doc.publicSubject?.trim()
    ? redactServerText(doc.publicSubject, knownIdentifiers)
    : doc.subject
      ? redactServerText(doc.subject, knownIdentifiers)
      : null;

  return {
    id: doc.id,
    protocolNumber: doc.protocolNumber,
    topic: doc.topic,
    subject: resolvedSubject,
    turma: doc.turma || null,
    status: doc.status,
    publicDemandText,
    publicResolutionText: publicResolutionText ? publicResolutionText.trim() : null,
    events: publicEvents,
    ...(doc.mergedProtocols && doc.mergedProtocols.length > 0
      ? { mergedProtocols: doc.mergedProtocols }
      : {}),
    publishedAt: doc.publishedAt || doc.updatedAt || doc.createdAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    closedAt: doc.closedAt || null,
  };
}
