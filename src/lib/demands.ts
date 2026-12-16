import type {
  DemandAttachment,
  DemandEvaluation,
  DemandEvent,
  DemandEventType,
  DemandStatus,
  DemandSubmission,
  DemandTopic,
  PublicDiaryEntry,
  PublicDiaryEvent,
} from '../types/domain';

export const DEMAND_TOPICS: ReadonlyArray<{
  topic: DemandTopic;
  hint: string;
  icon: string;
  confidential?: boolean;
}> = [
  {
    topic: 'Demanda de turma',
    hint: 'Assuntos coletivos, cronogramas, salas ou disciplinas',
    icon: 'groups',
  },
  {
    topic: 'Demanda pessoal',
    hint: 'Orientação acadêmica individual ou acompanhamento',
    icon: 'person',
  },
  {
    topic: 'Dúvida',
    hint: 'Perguntas sobre eventos, ligas, editais ou espaços',
    icon: 'help',
  },
  {
    topic: 'Reclamação',
    hint: 'Relato formal para mediação junto ao departamento',
    icon: 'report',
  },
  {
    topic: 'CAMBLU Mulher',
    hint: 'Sigiloso · lido apenas por duas integrantes mulheres da gestão',
    icon: 'shield_with_heart',
    confidential: true,
  },
];

export const VALID_DEMAND_TOPICS: readonly DemandTopic[] = DEMAND_TOPICS.map((t) => t.topic);

export const DEMAND_STATUS_META: Record<
  DemandStatus,
  {
    label: string;
    shortLabel: string;
    icon: string;
    badgeTone: 'blue' | 'gold' | 'success' | 'error';
    description: string;
    needsAdminAction: boolean;
    needsUserAction: boolean;
  }
> = {
  recebida: {
    label: 'Protocolada',
    shortLabel: 'Protocolada',
    icon: 'inbox',
    badgeTone: 'blue',
    description: 'Demanda registrada no sistema e aguardando triagem inicial da gestão.',
    needsAdminAction: true,
    needsUserAction: false,
  },
  em_analise: {
    label: 'Em Tramitação',
    shortLabel: 'Em Tramitação',
    icon: 'manage_search',
    badgeTone: 'blue',
    description: 'A diretoria já recebeu o processo e está realizando os encaminhamentos.',
    needsAdminAction: true,
    needsUserAction: false,
  },
  aguardando_usuario: {
    label: 'Aguardando Solicitante',
    shortLabel: 'Aguardando Você',
    icon: 'pending_actions',
    badgeTone: 'gold',
    description: 'A diretoria solicitou informações ou documentos complementares para prosseguir.',
    needsAdminAction: false,
    needsUserAction: true,
  },
  respondida_usuario: {
    label: 'Manifestação Enviada',
    shortLabel: 'Respondida',
    icon: 'mark_chat_unread',
    badgeTone: 'gold',
    description: 'O solicitante enviou uma nova resposta ou documento; aguardando análise da gestão.',
    needsAdminAction: true,
    needsUserAction: false,
  },
  em_revisao: {
    label: 'Em Revisão (Reaberta)',
    shortLabel: 'Em Revisão',
    icon: 'history_edu',
    badgeTone: 'error',
    description: 'Protocolo reaberto mediante solicitação de revisão com comentário do solicitante.',
    needsAdminAction: true,
    needsUserAction: false,
  },
  finalizada: {
    label: 'Finalizada',
    shortLabel: 'Finalizada',
    icon: 'task_alt',
    badgeTone: 'success',
    description: 'Processo concluído pela diretoria. Você pode avaliar o atendimento ou solicitar revisão.',
    needsAdminAction: false,
    needsUserAction: false,
  },
};

export const DEMAND_EVENT_META: Record<
  DemandEventType,
  { label: string; icon: string; tone: 'blue' | 'gold' | 'success' | 'error' }
> = {
  abertura: { label: 'Autuação', icon: 'description', tone: 'blue' },
  atualizacao: { label: 'Atualização da Gestão', icon: 'update', tone: 'blue' },
  solicitacao: { label: 'Solicitação de Documentos / Resposta', icon: 'assignment_late', tone: 'gold' },
  resposta_usuario: { label: 'Manifestação do Solicitante', icon: 'reply', tone: 'blue' },
  finalizacao: { label: 'Despacho Final', icon: 'verified', tone: 'success' },
  revisao: { label: 'Pedido de Revisão / Reabertura', icon: 'replay', tone: 'error' },
  avaliacao: { label: 'Avaliação do Atendimento', icon: 'star', tone: 'gold' },
};

export const DEMAND_RATING_LABELS: Record<number, string> = {
  1: 'Muito insatisfeito(a)',
  2: 'Insatisfeito(a)',
  3: 'Regular',
  4: 'Satisfeito(a)',
  5: 'Excelente atendimento',
};

export const ALLOWED_DEMAND_ATTACHMENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export const MAX_DEMAND_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_DEMO_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MB no fallback localStorage do modo demo
export const MAX_ATTACHMENTS_PER_EVENT = 3;
export const MAX_TOTAL_ATTACHMENTS_PER_DEMAND = 15;

const ACCESS_KEY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function formatProtocolNumber(year: number, sequence: number): string {
  const safeYear = Number.isFinite(year) ? Math.trunc(year) : new Date().getFullYear();
  const safeSeq = Math.max(1, Math.trunc(sequence));
  return `CAMBLU-${safeYear}-${String(safeSeq).padStart(4, '0')}`;
}

export function normalizeProtocolNumber(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function normalizeAccessKey(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (cleaned.length <= 4) return cleaned;
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 8)}`;
}

export function generateAccessKeyClient(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += ACCESS_KEY_ALPHABET[bytes[i] % ACCESS_KEY_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export async function hashAccessKeyClient(protocolNumber: string, accessKey: string): Promise<string> {
  const payload = `camblu-eproc:v1:${normalizeProtocolNumber(protocolNumber)}:${normalizeAccessKey(accessKey)}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(payload);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback determinístico FNV-1a em hexadecimal (apenas se WebCrypto não estiver disponível em ambientes antigos)
  let h1 = 0x811c9dc5;
  for (let i = 0; i < payload.length; i += 1) {
    h1 ^= payload.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return `fnv-${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function coerceIsoTimestamp(value: unknown, fallback?: string): string {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  if (value && typeof value === 'object') {
    const candidate = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof candidate.toDate === 'function') {
      try {
        return candidate.toDate().toISOString();
      } catch {
        // Ignora erro ao converter data
      }
    }
    const secs = typeof candidate.seconds === 'number' ? candidate.seconds : candidate._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      return new Date(secs * 1000).toISOString();
    }
  }
  return fallback || new Date().toISOString();
}

export function formatDemandDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatDemandDateOnly(isoOrYmd: string): string {
  const trimmed = String(isoOrYmd || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, day] = trimmed.split('-');
    return `${day}/${m}/${y}`;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return trimmed;
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(d);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateAttachmentFile(
  file: Pick<File, 'name' | 'type' | 'size'>,
  maxBytes = MAX_DEMAND_ATTACHMENT_BYTES,
): { ok: true; contentType: string } | { ok: false; error: string } {
  const lowerName = (file.name || '').toLowerCase();
  let resolvedType = (file.type || '').toLowerCase();
  if (!resolvedType) {
    if (lowerName.endsWith('.pdf')) resolvedType = 'application/pdf';
    else if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) resolvedType = 'image/jpeg';
    else if (lowerName.endsWith('.png')) resolvedType = 'image/png';
    else if (lowerName.endsWith('.webp')) resolvedType = 'image/webp';
  }
  if (!ALLOWED_DEMAND_ATTACHMENT_TYPES.includes(resolvedType as (typeof ALLOWED_DEMAND_ATTACHMENT_TYPES)[number])) {
    return { ok: false, error: `Arquivo "${file.name}" não suportado. Envie PDF, JPG, PNG ou WEBP.` };
  }
  if (file.size <= 0) {
    return { ok: false, error: `Arquivo "${file.name}" está vazio.` };
  }
  if (file.size > maxBytes) {
    return {
      ok: false,
      error: `Arquivo "${file.name}" excede o limite máximo de ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    };
  }
  return { ok: true, contentType: resolvedType };
}

export function countOpenSolicitations(events: DemandEvent[]): number {
  return events.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled).length;
}

export function countTotalAttachments(events: DemandEvent[]): number {
  return events.reduce((acc, ev) => acc + (ev.attachments?.length || 0), 0);
}

export function normalizeDemand(raw: Partial<DemandSubmission> & { id: string }): DemandSubmission {
  const createdAt = coerceIsoTimestamp(raw.createdAt);
  const topic: DemandTopic = VALID_DEMAND_TOPICS.includes(raw.topic as DemandTopic)
    ? (raw.topic as DemandTopic)
    : 'Demanda pessoal';
  const anonymous = Boolean(raw.anonymous);
  const confidential = typeof raw.confidential === 'boolean' ? raw.confidential : topic === 'CAMBLU Mulher';
  const trackingMode: 'account' | 'anonymous' =
    raw.trackingMode === 'account' || (!anonymous && Boolean(raw.ownerUid)) ? 'account' : 'anonymous';
  const protocolNumber = raw.protocolNumber
    ? normalizeProtocolNumber(raw.protocolNumber)
    : `CAMBLU-LEG-${raw.id.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase().padStart(4, '0')}`;

  const rawEvents = Array.isArray(raw.events) ? raw.events : [];
  const events: DemandEvent[] =
    rawEvents.length > 0
      ? rawEvents
          .map((ev, idx) => ({
            ...ev,
            id: ev.id || `evt-${idx + 1}`,
            sequence: typeof ev.sequence === 'number' && ev.sequence > 0 ? ev.sequence : idx + 1,
            createdAt: coerceIsoTimestamp(ev.createdAt, createdAt),
            attachments: Array.isArray(ev.attachments) ? ev.attachments : undefined,
            requestedItems: Array.isArray(ev.requestedItems) ? ev.requestedItems : undefined,
          }))
          .sort((a, b) => a.sequence - b.sequence)
      : [
          {
            id: `evt-init-${raw.id}`,
            sequence: 1,
            type: 'abertura',
            authorRole: 'solicitante',
            authorLabel: anonymous ? 'Solicitante (Anônimo)' : raw.senderName || raw.senderEmail || 'Solicitante',
            title: confidential ? 'Autuação Sigilosa — CAMBLU Mulher' : 'Autuação da Demanda',
            message: raw.message || '',
            resultingStatus: 'recebida',
            createdAt,
          },
        ];

  const validStatuses = Object.keys(DEMAND_STATUS_META) as DemandStatus[];
  const status: DemandStatus = validStatuses.includes(raw.status as DemandStatus)
    ? (raw.status as DemandStatus)
    : 'recebida';

  const lastEventAt = events[events.length - 1]?.createdAt || createdAt;
  const updatedAt = raw.updatedAt ? coerceIsoTimestamp(raw.updatedAt, lastEventAt) : lastEventAt;
  const evaluation: DemandEvaluation | null =
    raw.evaluation && typeof raw.evaluation.rating === 'number'
      ? {
          rating: Math.min(5, Math.max(1, Math.round(raw.evaluation.rating))),
          comment: raw.evaluation.comment || undefined,
          submittedAt: coerceIsoTimestamp(raw.evaluation.submittedAt, updatedAt),
        }
      : null;

  return {
    id: raw.id,
    protocolNumber,
    topic,
    subject: raw.subject ? String(raw.subject).trim() : undefined,
    status,
    trackingMode,
    ownerUid: trackingMode === 'account' ? raw.ownerUid || null : null,
    senderName: anonymous ? null : raw.senderName || null,
    senderEmail: anonymous ? null : raw.senderEmail || null,
    turma: raw.turma || null,
    anonymous,
    confidential,
    userAllowsPublic: Boolean(raw.userAllowsPublic),
    isPublic: Boolean(raw.isPublic),
    publicDemandText: raw.publicDemandText ? String(raw.publicDemandText).trim() : null,
    publicResolutionText: raw.publicResolutionText ? String(raw.publicResolutionText).trim() : null,
    publishedAt: raw.publishedAt ? coerceIsoTimestamp(raw.publishedAt) : null,
    message: raw.message || events[0]?.message || '',
    events,
    pendingRequestCount:
      typeof raw.pendingRequestCount === 'number' ? raw.pendingRequestCount : countOpenSolicitations(events),
    revisionCount:
      typeof raw.revisionCount === 'number'
        ? raw.revisionCount
        : events.filter((ev) => ev.type === 'revisao').length,
    evaluation,
    dispatchedEmail: Boolean(raw.dispatchedEmail),
    ...(Array.isArray(raw.participantUids) && raw.participantUids.length > 0
      ? { participantUids: raw.participantUids.map((u) => String(u)).filter(Boolean) }
      : {}),
    ...(Array.isArray(raw.mergedProtocols) && raw.mergedProtocols.length > 0
      ? { mergedProtocols: raw.mergedProtocols.map((p) => String(p)).filter(Boolean) }
      : {}),
    ...(Array.isArray(raw.mergedSourceIds) && raw.mergedSourceIds.length > 0
      ? { mergedSourceIds: raw.mergedSourceIds.map((s) => String(s)).filter(Boolean) }
      : {}),
    ...(typeof raw.mergedIntoId === 'string' && raw.mergedIntoId ? { mergedIntoId: raw.mergedIntoId } : {}),
    ...(typeof raw.mergedIntoProtocol === 'string' && raw.mergedIntoProtocol
      ? { mergedIntoProtocol: raw.mergedIntoProtocol }
      : {}),
    ...(raw.sharedWithViewer ? { sharedWithViewer: true } : {}),
    createdAt,
    updatedAt,
    closedAt: raw.closedAt ? coerceIsoTimestamp(raw.closedAt) : status === 'finalizada' ? updatedAt : null,
    ...(typeof raw.accessKey === 'string' && raw.accessKey.trim() ? { accessKey: raw.accessKey.trim() } : {}),
    accessKeyHash: raw.accessKeyHash,
    accessKeyDemo: raw.accessKeyDemo,
  };
}

export function canUserRespond(demand: DemandSubmission): boolean {
  return demand.status !== 'finalizada';
}

export function canUserEvaluate(demand: DemandSubmission): boolean {
  return demand.status === 'finalizada' && !demand.evaluation;
}

export function canUserRequestRevision(demand: DemandSubmission): boolean {
  return demand.status === 'finalizada';
}

export function buildReceiptText(params: {
  protocolNumber: string;
  accessKey?: string | null;
  topic: DemandTopic;
  subject?: string;
  createdAt: string;
  trackingMode: 'account' | 'anonymous';
}): string {
  const lines = [
    '====================================================',
    '  CAMBLU — CENTRO ACADÊMICO DE MEDICINA DE BLUMENAU',
    '  COMPROVANTE DE PROTOCOLO ELETRÔNICO',
    '====================================================',
    '',
    `Protocolo:        ${params.protocolNumber}`,
    params.accessKey ? `Chave de Acesso:  ${params.accessKey}` : 'Acompanhamento:   Vinculado à sua Conta Google',
    `Tópico:           ${params.topic}`,
    params.subject ? `Assunto:          ${params.subject}` : null,
    `Data de Autuação: ${formatDemandDateTime(params.createdAt)}`,
    `Modalidade:       ${params.trackingMode === 'anonymous' ? 'Anônimo (Sigiloso)' : 'Identificado (Conta Google)'}`,
    '',
    'Como acompanhar:',
    params.trackingMode === 'anonymous'
      ? 'Acesse camblu.org/demandas > aba "Acompanhar Processo" e informe o Nº de Protocolo e a Chave de Acesso acima.'
      : 'Acesse camblu.org/demandas > aba "Acompanhar Processo" conectado à sua Conta Google.',
    params.accessKey
      ? '\nIMPORTANTE: Guarde sua Chave de Acesso em local seguro. Por privacidade, ela não pode ser recuperada depois.'
      : null,
    '====================================================',
  ];
  return lines.filter((line) => line !== null).join('\n');
}

export interface DemandsAdminSummary {
  total: number;
  recebida: number;
  emAndamento: number;
  aguardandoUsuario: number;
  emRevisao: number;
  finalizada: number;
  cambluMulher: number;
  needsAdminAction: number;
  evaluatedCount: number;
  averageRating: number | null;
}

export function computeDemandsAdminSummary(demands: DemandSubmission[]): DemandsAdminSummary {
  let recebida = 0;
  let emAndamento = 0;
  let aguardandoUsuario = 0;
  let emRevisao = 0;
  let finalizada = 0;
  let cambluMulher = 0;
  let needsAdminAction = 0;
  let ratingSum = 0;
  let evaluatedCount = 0;

  for (const d of demands) {
    if (d.topic === 'CAMBLU Mulher' || d.confidential) cambluMulher += 1;
    if (DEMAND_STATUS_META[d.status]?.needsAdminAction) needsAdminAction += 1;
    if (d.status === 'recebida') recebida += 1;
    else if (d.status === 'em_analise' || d.status === 'respondida_usuario') emAndamento += 1;
    else if (d.status === 'aguardando_usuario') aguardandoUsuario += 1;
    else if (d.status === 'em_revisao') emRevisao += 1;
    else if (d.status === 'finalizada') finalizada += 1;

    if (d.evaluation && typeof d.evaluation.rating === 'number') {
      ratingSum += d.evaluation.rating;
      evaluatedCount += 1;
    }
  }

  return {
    total: demands.length,
    recebida,
    emAndamento,
    aguardandoUsuario,
    emRevisao,
    finalizada,
    cambluMulher,
    needsAdminAction,
    evaluatedCount,
    averageRating: evaluatedCount > 0 ? Number((ratingSum / evaluatedCount).toFixed(2)) : null,
  };
}

export function sortDemandsForAdmin(demands: DemandSubmission[]): DemandSubmission[] {
  const priorityWeight: Record<DemandStatus, number> = {
    em_revisao: 0,
    respondida_usuario: 1,
    recebida: 2,
    em_analise: 3,
    aguardando_usuario: 4,
    finalizada: 5,
  };
  return [...demands].sort((a, b) => {
    const wa = priorityWeight[a.status] ?? 9;
    const wb = priorityWeight[b.status] ?? 9;
    if (wa !== wb) return wa - wb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function getAttachmentIcon(contentType: string): string {
  if (contentType === 'application/pdf') return 'picture_as_pdf';
  if (contentType.startsWith('image/')) return 'image';
  return 'attach_file';
}

export function sanitizeAttachmentForDisplay(att: DemandAttachment): DemandAttachment {
  return {
    id: att.id,
    fileName: att.fileName,
    contentType: att.contentType,
    sizeBytes: att.sizeBytes,
    storagePath: att.storagePath,
    downloadUrl: att.downloadUrl,
    uploadedAt: att.uploadedAt,
    uploadedBy: att.uploadedBy,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PROTECTED_INSTITUTION_TERMS = new Set([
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

function normalizeInstitutionTerm(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Mascara automaticamente e-mails, CPFs, telefones e nomes conhecidos com `[REDACTED]`
 * para publicação segura no Diário Oficial.
 * Nunca mascara nomes de instituições, órgãos ou instâncias acadêmicas.
 */
export function redactTextForDiary(
  rawText: string,
  knownNamesOrEmails: Array<string | null | undefined> = [],
): string {
  let out = String(rawText || '').trim();
  if (!out) return '';

  // E-mails
  out = out.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED]');
  // CPFs (formatados ou 11 dígitos isolados)
  out = out.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[REDACTED]');
  // Telefones BR ((47) 99999-9999 ou similares)
  out = out.replace(/(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?(?:9?\d{4}[-.\s]?\d{4})\b/g, '[REDACTED]');
  // Matrículas, RGs e CEPs
  out = out.replace(/\b(?:R\.?G\.?|Matr[íi]cula|RA)\s*[:#º°]?\s*[A-Za-z0-9.-]{5,14}\b/gi, '[REDACTED]');
  out = out.replace(/\b\d{5}-\d{3}\b/g, '[REDACTED]');
  // @handles de redes sociais
  out = out.replace(/(^|[\s(])@[a-zA-Z0-9._]{3,30}\b/g, '$1[REDACTED]');

  for (const candidate of knownNamesOrEmails) {
    const clean = String(candidate || '').trim();
    if (clean.length < 3) continue;
    if (!PROTECTED_INSTITUTION_TERMS.has(normalizeInstitutionTerm(clean))) {
      const fullRegex = new RegExp(escapeRegExp(clean), 'gi');
      out = out.replace(fullRegex, '[REDACTED]');
    }

    // Também mascara partes do nome com >= 4 letras (evita palavras curtas e termos institucionais)
    for (const part of clean.split(/\s+/)) {
      if (part.length >= 4 && !PROTECTED_INSTITUTION_TERMS.has(normalizeInstitutionTerm(part))) {
        const partRegex = new RegExp(`\\b${escapeRegExp(part)}\\b`, 'gi');
        out = out.replace(partRegex, '[REDACTED]');
      }
    }
  }

  return out;
}

export function buildPublicDiaryEntry(demand: DemandSubmission): PublicDiaryEntry {
  const knownIdentifiers = [
    demand.senderName,
    demand.senderEmail,
    ...demand.events
      .filter((ev) => ev.authorRole !== 'diretoria' && ev.authorRole !== 'sistema')
      .map((ev) => ev.authorLabel),
  ];
  const latestFinal = [...demand.events].reverse().find((ev) => ev.type === 'finalizacao');
  const rawDemandText = demand.publicDemandText?.trim() || redactTextForDiary(demand.message, knownIdentifiers);
  const rawResolutionText =
    demand.publicResolutionText !== undefined
      ? demand.publicResolutionText
      : latestFinal
        ? redactTextForDiary(latestFinal.message, knownIdentifiers)
        : null;

  const publicEvents: PublicDiaryEvent[] = (
    demand.publicEvents && demand.publicEvents.length > 0 ? demand.publicEvents : demand.events
  ).map((ev, idx) => ({
    id: ev.id,
    sequence: ev.sequence || idx + 1,
    type: ev.type,
    authorRole: ev.authorRole,
    authorLabel:
      ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
        ? ev.authorLabel
        : '[REDACTED]',
    title: redactTextForDiary(ev.title, knownIdentifiers),
    message: redactTextForDiary(ev.message, knownIdentifiers),
    ...(ev.requestedItems && ev.requestedItems.length > 0
      ? { requestedItems: ev.requestedItems.map((item) => redactTextForDiary(item, knownIdentifiers)) }
      : {}),
    ...(ev.dueDate ? { dueDate: ev.dueDate } : {}),
    ...(ev.resultingStatus ? { resultingStatus: ev.resultingStatus } : {}),
    createdAt: ev.createdAt,
  }));

  const subjectText = demand.publicSubject?.trim()
    ? redactTextForDiary(demand.publicSubject, knownIdentifiers)
    : demand.subject
      ? redactTextForDiary(demand.subject, knownIdentifiers)
      : null;

  return {
    id: demand.id,
    protocolNumber: demand.protocolNumber,
    topic: demand.topic,
    subject: subjectText,
    turma: demand.turma || null,
    status: demand.status,
    publicDemandText: rawDemandText,
    publicResolutionText: rawResolutionText ? rawResolutionText.trim() : null,
    events: publicEvents,
    ...(demand.mergedProtocols && demand.mergedProtocols.length > 0
      ? { mergedProtocols: demand.mergedProtocols }
      : {}),
    publishedAt: demand.publishedAt || demand.updatedAt || demand.createdAt,
    createdAt: demand.createdAt,
    updatedAt: demand.updatedAt,
    closedAt: demand.closedAt || null,
  };
}
