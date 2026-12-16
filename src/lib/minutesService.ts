import { API_BASE_URL, getAuthHeaders, isFirebaseConfigured } from './firebase';
import { DEMAND_STATUS_META } from './demands';
import type {
  CertificateRecord,
  DemandSubmission,
  GestaoPrivateMeta,
  GestaoTerm,
  MeetingAgendaItem,
  MeetingAttendanceEntry,
  MeetingMinute,
  MeetingMinuteType,
  PublicMeetingMinute,
  UserProfile,
} from '../types/domain';

export const MEETING_TYPE_LABELS: Record<MeetingMinuteType, string> = {
  ordinaria: 'Ordinária',
  extraordinaria: 'Extraordinária',
  assembleia: 'Assembleia Geral',
};

export function createAgendaItem(order: number, partial?: Partial<MeetingAgendaItem>): MeetingAgendaItem {
  return {
    id: partial?.id || `pauta-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    order,
    title: partial?.title ?? '',
    notes: partial?.notes ?? '',
    formattedText: partial?.formattedText ?? '',
    activeTab: partial?.activeTab ?? 'notes',
    ...(partial?.formattedAt ? { formattedAt: partial.formattedAt } : {}),
    ...(partial?.sourceDemandId ? { sourceDemandId: partial.sourceDemandId } : {}),
    ...(partial?.sourceProtocolNumber ? { sourceProtocolNumber: partial.sourceProtocolNumber } : {}),
  };
}

/**
 * Lists non-confidential open demands from `/back/demandas` eligible for 1-click import into meeting agendas.
 * Strictly excludes confidential CAMBLU Mulher submissions so sensitive reports never leak into general minutes.
 */
export function listOpenImportableDemands(demands: DemandSubmission[]): DemandSubmission[] {
  return demands
    .filter((d) => !d.confidential && d.topic !== 'CAMBLU Mulher' && d.status !== 'finalizada')
    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));
}

export function filterUnimportedOpenDemands(
  openDemands: DemandSubmission[],
  existingAgendas: MeetingAgendaItem[],
): DemandSubmission[] {
  const importedIds = new Set(
    existingAgendas.map((a) => a.sourceDemandId).filter((v): v is string => Boolean(v)),
  );
  const importedProtocols = new Set(
    existingAgendas.map((a) => a.sourceProtocolNumber).filter((v): v is string => Boolean(v)),
  );
  return openDemands.filter((d) => {
    if (importedIds.has(d.id) || importedProtocols.has(d.protocolNumber)) return false;
    const protocolTag = `[${d.protocolNumber}]`;
    return !existingAgendas.some((a) => a.title.includes(protocolTag));
  });
}

export function buildAgendaItemsFromDemands(
  openDemands: DemandSubmission[],
  existingAgendas: MeetingAgendaItem[] = [],
): MeetingAgendaItem[] {
  const pending = filterUnimportedOpenDemands(openDemands, existingAgendas);
  const hasOnlySingleBlank =
    existingAgendas.length === 1 &&
    !existingAgendas[0].title.trim() &&
    !existingAgendas[0].notes.trim() &&
    !existingAgendas[0].formattedText.trim();

  const baseAgendas = hasOnlySingleBlank ? [] : [...existingAgendas];
  let nextOrder = baseAgendas.length + 1;

  const created = pending.map((d) => {
    const statusLabel = DEMAND_STATUS_META[d.status]?.label || d.status;
    const subjectOrTopic = (d.subject || '').trim() || d.topic;
    const turmaSuffix = d.turma ? ` (Turma ${d.turma})` : '';
    const title = `[${d.protocolNumber}] ${subjectOrTopic}${turmaSuffix}`;
    const noteLines = [
      `Demanda aberta em /back/demandas — Protocolo ${d.protocolNumber} | Categoria: ${d.topic} | Situação: ${statusLabel}${d.turma ? ` | Turma ${d.turma}` : ''}.`,
      d.message ? `Síntese do relato: ${d.message.trim()}` : '',
    ].filter(Boolean);

    return createAgendaItem(nextOrder++, {
      title,
      notes: noteLines.join('\n'),
      sourceDemandId: d.id,
      sourceProtocolNumber: d.protocolNumber,
    });
  });

  const combined = [...baseAgendas, ...created].map((ag, idx) => ({ ...ag, order: idx + 1 }));
  return combined.length > 0 ? combined : [createAgendaItem(1)];
}

export function syncAttendanceWithGestao(
  currentAttendance: MeetingAttendanceEntry[],
  gestao?: GestaoTerm,
): MeetingAttendanceEntry[] {
  if (!gestao) return currentAttendance;
  const existingById = new Map<string, MeetingAttendanceEntry>();
  for (const item of currentAttendance) {
    existingById.set(item.memberId, item);
  }

  const synced: MeetingAttendanceEntry[] = gestao.members.map((member) => {
    const prev = existingById.get(member.id);
    return {
      memberId: member.id,
      name: member.name,
      cargo: member.cargo,
      photoUrl: member.photoUrl,
      status: prev?.status || 'presente',
      ...(prev?.justification ? { justification: prev.justification } : {}),
    };
  });

  // Preserve any historical attendees removed later from the term roster
  for (const prev of currentAttendance) {
    if (!gestao.members.some((m) => m.id === prev.memberId)) {
      synced.push(prev);
    }
  }

  return synced;
}

export function createBlankMeetingMinute(params: {
  latestGestao?: GestaoTerm;
  existingMinutes: MeetingMinute[];
  creatorEmail?: string;
  importOpenDemands?: DemandSubmission[];
}): MeetingMinute {
  const { latestGestao, existingMinutes, creatorEmail, importOpenDemands } = params;
  const now = new Date();
  const nowIso = now.toISOString();
  const localDate = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');

  const gestaoId = latestGestao?.id || 'gestao-atual';
  const gestaoName = latestGestao?.chapaName || 'Diretoria CAMBLU';
  const gestaoYear = latestGestao?.year || now.getFullYear();

  const sameTermMinutes = existingMinutes.filter((m) => m.gestaoId === gestaoId);
  const maxNumber = sameTermMinutes.reduce((max, m) => Math.max(max, Number(m.ataNumber) || 0), 0);
  const nextNumber = maxNumber + 1;

  const agendas =
    importOpenDemands && importOpenDemands.length > 0
      ? buildAgendaItemsFromDemands(importOpenDemands, [])
      : [createAgendaItem(1)];

  return {
    id: `ata-${gestaoYear}-${String(nextNumber).padStart(3, '0')}-${Date.now().toString(36)}`,
    ataNumber: nextNumber,
    title: `${nextNumber}ª Reunião Ordinária — ${gestaoName}`,
    meetingType: 'ordinaria',
    meetingDate: localDate,
    startTime: '19:00',
    endTime: '20:30',
    location: 'Sala do CAMBLU — Campus I FURB, Blumenau/SC',
    gestaoId,
    gestaoName,
    gestaoYear,
    hoursOverride: null,
    attendance: syncAttendanceWithGestao([], latestGestao),
    agendas,
    status: 'draft',
    publishedAt: null,
    publishedPdfUrl: null,
    publishedPdfStoragePath: null,
    publishedSnapshotUpdatedAt: null,
    ...(creatorEmail ? { createdByEmail: creatorEmail, updatedByEmail: creatorEmail } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function resolveAgendaEffectiveText(item: MeetingAgendaItem): string {
  const finalClean = (item.formattedText || '').trim();
  if (finalClean) return finalClean;
  return (item.notes || '').trim();
}

export function buildPublicMeetingMinute(
  minute: MeetingMinute,
  pdfUrl: string | null | undefined,
  publishedAtIso: string,
): PublicMeetingMinute {
  const presentCount = minute.attendance.filter((a) => a.status === 'presente').length;
  const justifiedCount = minute.attendance.filter((a) => a.status === 'justificado').length;
  const absentCount = minute.attendance.filter((a) => a.status === 'ausente').length;

  return {
    id: minute.id,
    ataNumber: minute.ataNumber,
    title: minute.title.trim() || `${minute.ataNumber}ª Reunião — ${minute.gestaoName}`,
    meetingType: minute.meetingType,
    meetingDate: minute.meetingDate,
    startTime: minute.startTime,
    endTime: minute.endTime,
    location: minute.location,
    gestaoId: minute.gestaoId,
    gestaoName: minute.gestaoName,
    gestaoYear: minute.gestaoYear,
    presentCount,
    justifiedCount,
    absentCount,
    attendanceSummary: minute.attendance.map((a) => ({
      memberId: a.memberId,
      name: a.name,
      cargo: String(a.cargo || ''),
      status: a.status,
    })),
    agendaSummaries: minute.agendas
      .filter((ag) => Boolean(ag.title.trim() || ag.formattedText.trim() || ag.notes.trim()))
      .map((ag, idx) => ({
        order: idx + 1,
        title: ag.title.trim() || `Pauta ${idx + 1}`,
        finalText: resolveAgendaEffectiveText(ag),
      })),
    pdfUrl: pdfUrl || null,
    publishedAt: minute.publishedAt || publishedAtIso,
    updatedAt: publishedAtIso,
  };
}

/**
 * Local institutional prose formatter used only in offline demo mode (`!isFirebaseConfigured`)
 * so localhost testing experiences the full AI workflow without requiring cloud credentials.
 */
export function formatNotesLocallyForDemo(title: string, notes: string): string {
  const cleanTitle = title.trim();
  const fragments = notes
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);

  if (fragments.length === 0) {
    return cleanTitle
      ? `Em relação à pauta "${cleanTitle}", o assunto foi apresentado aos membros presentes para conhecimento institucional, registrando-se anuência da diretoria sem ressalvas adicionais.`
      : '';
  }

  const normalized = fragments.map((frag) => {
    const body = frag.replace(/[.!;:,]+$/, '');
    return body.charAt(0).toLowerCase() + body.slice(1);
  });

  const lead = cleanTitle
    ? `Passando-se à apreciação da pauta "${cleanTitle}", foram expostos e debatidos pela diretoria os seguintes pontos: `
    : 'Em prosseguimento à ordem do dia, registrou-se a discussão acerca de: ';

  return `${lead}${normalized.join('; ')}. Após deliberação colegiada entre os membros presentes, restaram aprovados por unanimidade os encaminhamentos estabelecidos.`;
}

export async function requestInstitutionalMinutesFormatting(params: {
  meetingTitle: string;
  gestaoName: string;
  meetingDate: string;
  items: Array<{ id: string; title: string; notes: string }>;
}): Promise<Array<{ id: string; formattedText: string }>> {
  const validItems = params.items.filter((i) => Boolean(i.notes.trim() || i.title.trim()));
  if (validItems.length === 0) {
    throw new Error('Escreva anotações na pauta antes de transformar em descrição institucional.');
  }

  if (!isFirebaseConfigured) {
    // Realistic async delay so the light-blue & purple AI shimmer skeleton animates smoothly in Demo Mode
    await new Promise((resolve) => window.setTimeout(resolve, 920));
    return validItems.map((item) => ({
      id: item.id,
      formattedText: formatNotesLocallyForDemo(item.title, item.notes),
    }));
  }

  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/minutes/format`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      meetingTitle: params.meetingTitle,
      gestaoName: params.gestaoName,
      meetingDate: params.meetingDate,
      items: validItems,
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    items?: Array<{ id: string; formattedText: string }>;
  } | null;

  if (!res.ok || !payload?.ok || !Array.isArray(payload.items)) {
    throw new Error(payload?.error || `Falha ao formatar pauta (HTTP ${res.status}).`);
  }

  return payload.items;
}

export interface MemberTermAttendanceReport {
  memberId: string;
  name: string;
  cargo: string;
  email: string;
  hasEmail: boolean;
  hasSignature: boolean;
  presentCount: number;
  abonadaCount: number;
  justifiedCount: number;
  absentCount: number;
  totalMeetings: number;
  presencePercent: number; // strictly present / total
  effectivePercent: number; // (present + abonada + justified) / total
  totalHours: number;
  eligible: boolean;
}

export function computeGestaoAttendanceReport(params: {
  gestao: GestaoTerm;
  privateMeta?: GestaoPrivateMeta;
  minutes: MeetingMinute[];
  hoursPerMeeting: number;
  countJustifiedHours?: boolean;
  minAttendancePercent?: number;
  onlyPublished?: boolean;
}): {
  relevantMinutes: MeetingMinute[];
  rows: MemberTermAttendanceReport[];
} {
  const {
    gestao,
    privateMeta,
    minutes,
    hoursPerMeeting,
    countJustifiedHours = false,
    minAttendancePercent = 0,
    onlyPublished = false,
  } = params;

  const safeHours = Math.max(0, Number(hoursPerMeeting) || 0);
  const relevantMinutes = minutes.filter(
    (m) => m.gestaoId === gestao.id && (!onlyPublished || m.status === 'published'),
  );
  const totalMeetings = relevantMinutes.length;

  const rows: MemberTermAttendanceReport[] = gestao.members.map((member) => {
    const priv = privateMeta?.membersMeta?.[member.id];
    const email = (priv?.email || '').trim().toLowerCase();
    const hasEmail = Boolean(email);
    const hasSignature = Boolean(priv?.signatureUrl || priv?.signatureStoragePath);

    let presentCount = 0;
    let abonadaCount = 0;
    let justifiedCount = 0;
    let absentCount = 0;
    let totalHours = 0;

    for (const minute of relevantMinutes) {
      const entry = minute.attendance.find((a) => a.memberId === member.id);
      const meetingHours =
        typeof minute.hoursOverride === 'number' && minute.hoursOverride > 0
          ? minute.hoursOverride
          : safeHours;

      if (!entry || entry.status === 'ausente') {
        absentCount += 1;
      } else if (entry.status === 'abonada') {
        abonadaCount += 1;
        totalHours += meetingHours;
      } else if (entry.status === 'justificado') {
        justifiedCount += 1;
        if (countJustifiedHours) {
          totalHours += meetingHours;
        }
      } else if (entry.status === 'presente') {
        presentCount += 1;
        totalHours += meetingHours;
      }
    }

    const roundedHours = Math.round(totalHours * 100) / 100;
    const presencePercent = totalMeetings > 0 ? Math.round((presentCount / totalMeetings) * 100) : 0;
    const effectivePercent =
      totalMeetings > 0 ? Math.round(((presentCount + abonadaCount + justifiedCount) / totalMeetings) * 100) : 0;
    const eligible = hasEmail && roundedHours > 0 && effectivePercent >= minAttendancePercent;

    return {
      memberId: member.id,
      name: member.name,
      cargo: member.cargo,
      email,
      hasEmail,
      hasSignature,
      presentCount,
      abonadaCount,
      justifiedCount,
      absentCount,
      totalMeetings,
      presencePercent,
      effectivePercent,
      totalHours: roundedHours,
      eligible,
    };
  });

  return { relevantMinutes, rows };
}

export async function issueGestaoTermCertificates(params: {
  gestao: GestaoTerm;
  hoursPerMeeting: number;
  countJustifiedHours: boolean;
  minAttendancePercent: number;
  notifyByEmail: boolean;
  selectedRows: MemberTermAttendanceReport[];
  demoUsers?: UserProfile[];
  upsertCertificateLocal?: (cert: CertificateRecord) => Promise<void>;
}): Promise<{ issuedCount: number; emailsDispatched: number; certificates: CertificateRecord[] }> {
  const {
    gestao,
    hoursPerMeeting,
    countJustifiedHours,
    minAttendancePercent,
    notifyByEmail,
    selectedRows,
    demoUsers = [],
    upsertCertificateLocal,
  } = params;

  const validRows = selectedRows.filter((r) => r.hasEmail && r.totalHours > 0);
  if (validRows.length === 0) {
    throw new Error('Selecione ao menos um membro com e-mail vinculado e horas de presença maiores que zero.');
  }

  if (!isFirebaseConfigured) {
    const nowIso = new Date().toISOString();
    const created: CertificateRecord[] = [];
    for (const row of validRows) {
      const matchedUser = demoUsers.find((u) => u.email.trim().toLowerCase() === row.email);
      const shortCode = `${gestao.id}-${row.memberId}`
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(-6)
        .toUpperCase();
      const attendanceLabel =
        row.abonadaCount > 0
          ? `Gestão ${gestao.year} · ${row.presentCount} presença(s) e ${row.abonadaCount} falta(s) abonada(s) em ${row.totalMeetings} reuniões (${hoursPerMeeting}h/reunião)`
          : `Gestão ${gestao.year} · Presença em ${row.presentCount} de ${row.totalMeetings} reuniões (${hoursPerMeeting}h/reunião)`;

      const cert: CertificateRecord = {
        id: `cert-gestao-${gestao.id}-${row.memberId}`,
        code: `CAMBLU-${gestao.year}-GESTAO-${shortCode}`,
        ticketId: `gestao-${gestao.id}-${row.memberId}`,
        eventId: `gestao-${gestao.id}`,
        eventTitle: `${gestao.chapaName} (${gestao.year}) — ${row.cargo}`,
        eventDateLabel: attendanceLabel,
        ownerUid: matchedUser?.uid || `pending-email:${row.email}`,
        ownerName: row.name,
        ownerCpf: matchedUser?.cpf || '',
        ownerEmail: row.email,
        memberCargo: row.cargo,
        certificateKind: 'gestao',
        meetingsPresentCount: row.presentCount + row.abonadaCount,
        meetingsTotalCount: row.totalMeetings,
        hoursPerMeeting,
        totalHours: row.totalHours,
        issuedAt: nowIso,
      };
      if (upsertCertificateLocal) {
        await upsertCertificateLocal(cert);
      }
      created.push(cert);
    }
    return {
      issuedCount: created.length,
      emailsDispatched: notifyByEmail ? created.length : 0,
      certificates: created,
    };
  }

  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/minutes/issue-certificates`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      gestaoId: gestao.id,
      gestaoName: gestao.chapaName,
      gestaoYear: gestao.year,
      hoursPerMeeting,
      countJustifiedHours,
      minAttendancePercent,
      notifyByEmail,
      recipients: validRows.map((r) => ({
        memberId: r.memberId,
        name: r.name,
        cargo: r.cargo,
        email: r.email,
        presentCount: r.presentCount,
        abonadaCount: r.abonadaCount,
        justifiedCount: r.justifiedCount,
        absentCount: r.absentCount,
        totalMeetings: r.totalMeetings,
        totalHours: r.totalHours,
      })),
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
    issuedCount?: number;
    emailsDispatched?: number;
    certificates?: CertificateRecord[];
  } | null;

  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `Falha ao emitir certificados da gestão (HTTP ${res.status}).`);
  }

  return {
    issuedCount: payload.issuedCount || 0,
    emailsDispatched: payload.emailsDispatched || 0,
    certificates: payload.certificates || [],
  };
}
