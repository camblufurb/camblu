import { API_BASE_URL, getAuthHeaders, isFirebaseConfigured } from './firebase';
import { logError, logInfo, logWarn } from './logger';
import type { CambluEvent, CertificateRecord, Ticket } from '../types/domain';

export interface CheckinValidationInput {
  rawCode: string;
  expectedEventId?: string;
  events: CambluEvent[];
  tickets: Ticket[];
  certificates: CertificateRecord[];
  updateTicket: (ticket: Ticket) => Promise<void>;
  upsertCertificate: (cert: CertificateRecord) => Promise<void>;
}

export interface CheckinValidationResult {
  status: 'ok' | 'already' | 'wrong_event' | 'not_found' | 'empty';
  message: string;
  ownerName?: string;
  qrLabel?: string;
  totalHours?: number;
}

export async function validateTicketQrCheckin({
  rawCode,
  expectedEventId,
  events,
  tickets,
  certificates,
  updateTicket,
  upsertCertificate,
}: CheckinValidationInput): Promise<CheckinValidationResult> {
  const code = rawCode.trim();
  if (!code) {
    return { status: 'empty', message: 'Informe um código QR válido.' };
  }

  const localMatch = tickets.find((t) => t.qrInstances.some((q) => q.qrCode === code));
  if (localMatch && expectedEventId && localMatch.eventId !== expectedEventId) {
    return {
      status: 'wrong_event',
      message: `Este QR Code pertence a "${localMatch.eventTitle}", não ao evento aberto.`,
    };
  }

  if (isFirebaseConfigured && (!expectedEventId || !localMatch || localMatch.eventId === expectedEventId)) {
    logInfo('Checkin', 'Validando QR Code no backend /api/tickets/checkin', { code, expectedEventId });
    try {
      const res = await fetch(`${API_BASE_URL}/tickets/checkin`, {
        method: 'POST',
        headers: await getAuthHeaders(),
        body: JSON.stringify({ qrCode: code, expectedEventId }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ownerName?: string;
        totalHours?: number;
        qrLabel?: string;
        error?: string;
        code?: string;
      };
      if (res.ok) {
        const ownerName = payload.ownerName || 'Participante';
        const totalHours = Number(payload.totalHours || 0);
        logInfo('Checkin', 'Presença confirmada pelo backend', { code, ownerName });
        return {
          status: 'ok',
          ownerName,
          qrLabel: payload.qrLabel,
          totalHours,
          message: `Presença confirmada: ${ownerName} (Total ${totalHours}h)!`,
        };
      }
      if (res.status === 409 && payload.code === 'wrong_event') {
        return {
          status: 'wrong_event',
          message: payload.error || 'Este QR Code pertence a outro evento.',
        };
      }
      if (res.status === 409) {
        return {
          status: 'already',
          message: payload.error || 'Este QR Code já teve presença registrada.',
        };
      }
      if (res.status === 400 || res.status === 403 || res.status === 404) {
        return {
          status: 'not_found',
          message: payload.error || `QR Code "${code}" não encontrado ou inválido.`,
        };
      }
      logWarn('Checkin', `Backend /api/tickets/checkin retornou HTTP ${res.status}`, {
        status: res.status,
      });
      return {
        status: 'not_found',
        message: payload.error || 'Falha no servidor ao validar QR Code. Tente novamente.',
      };
    } catch (err) {
      logError('Checkin', 'adminCheckin.confirmTicketCheckin -> POST /api/tickets/checkin', err, { code });
      return {
        status: 'not_found',
        message: 'Sem conexão com o servidor de credenciamento. Tente novamente.',
      };
    }
  }

  if (!localMatch) {
    return {
      status: 'not_found',
      message: `QR Code "${code}" não encontrado entre os ingressos emitidos.`,
    };
  }

  const qrItem = localMatch.qrInstances.find((q) => q.qrCode === code)!;
  if (qrItem.checkedInAt) {
    return {
      status: 'already',
      ownerName: localMatch.ownerName,
      qrLabel: qrItem.label,
      message: `QR Code já validado anteriormente para ${localMatch.ownerName} (${qrItem.label}).`,
    };
  }

  const updatedInstances = localMatch.qrInstances.map((q) =>
    q.qrCode === code
      ? { ...q, checkedInAt: new Date().toISOString(), checkedInBy: 'camblufurb@gmail.com' }
      : q,
  );
  const updatedTicket: Ticket = { ...localMatch, qrInstances: updatedInstances };
  await updateTicket(updatedTicket);

  const totalHours = updatedInstances
    .filter((q) => Boolean(q.checkedInAt))
    .reduce((acc, q) => acc + q.certificateHours, 0);

  const existingCert = certificates.find(
    (c) => c.ticketId === localMatch.id && c.eventId === localMatch.eventId,
  );
  const ev = events.find((e) => e.id === localMatch.eventId);

  const certRecord: CertificateRecord = {
    id: existingCert?.id || `cert-${localMatch.id}`,
    code: existingCert?.code || `CAMBLU-${new Date().getFullYear()}-${localMatch.id.slice(-5).toUpperCase()}`,
    ticketId: localMatch.id,
    eventId: localMatch.eventId,
    eventTitle: localMatch.eventTitle,
    eventDateLabel: ev
      ? new Date(ev.startAt).toLocaleDateString('pt-BR', { dateStyle: 'long' })
      : 'Blumenau/SC',
    ownerUid: localMatch.ownerUid,
    ownerName: localMatch.ownerName,
    ownerCpf: localMatch.ownerCpf,
    totalHours,
    issuedAt: new Date().toISOString(),
    templateConfig: ev?.certificateTemplate,
  };

  await upsertCertificate(certRecord);

  return {
    status: 'ok',
    ownerName: localMatch.ownerName,
    qrLabel: qrItem.label,
    totalHours,
    message: `Presença confirmada: ${localMatch.ownerName} (+${qrItem.certificateHours}h -> Total ${totalHours}h)!`,
  };
}
