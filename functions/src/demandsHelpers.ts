import type { Request } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import {
  normalizeProtocolNumber,
  redactServerText,
  verifyAccessKeyServer,
  type ServerDemandDoc,
  type ServerDemandEvent,
  type ServerPublicDiaryEvent,
} from './demands.js';
import { resolveAdminAccess, type AdminAccessResolution } from './governance.js';
import { sanitizeHeaderString, verifyMulherUnlockToken } from './securityHelpers.js';

export type DemandCallerRole = 'admin' | 'owner' | 'anonymous';

/**
 * Reúne todos os identificadores conhecidos de um processo (incluindo coparticipantes de processos
 * unificados e autores solicitantes nos autos) para garantir anonimização completa no Diário Oficial.
 */
export function collectDemandKnownIdentifiers(demand: Pick<
  ServerDemandDoc,
  'senderName' | 'senderEmail' | 'participantEmails' | 'events'
>): string[] {
  const candidates: Array<string | null | undefined> = [
    demand.senderName,
    demand.senderEmail,
    ...(Array.isArray(demand.participantEmails) ? demand.participantEmails : []),
    ...(Array.isArray(demand.events)
      ? demand.events
          .filter((ev) => ev.authorRole !== 'diretoria' && ev.authorRole !== 'sistema')
          .map((ev) => ev.authorLabel)
      : []),
  ];

  const unique = new Set<string>();
  for (const item of candidates) {
    const clean = String(item || '').trim();
    if (
      clean.length >= 3 &&
      clean.toLowerCase() !== 'solicitante' &&
      clean.toLowerCase() !== 'solicitante (anônimo)' &&
      clean !== '[REDACTED]'
    ) {
      unique.add(clean);
    }
  }
  return Array.from(unique);
}

/**
 * Sanitiza e aplica `[REDACTED]` em eventos públicos enviados para publicação no Diário Oficial.
 */
export function sanitizePublicDiaryEvents(
  publicEvents: ServerPublicDiaryEvent[] | undefined,
  knownIdentifiers: Array<string | null | undefined>,
  nowIso: string,
): ServerPublicDiaryEvent[] | undefined {
  if (!Array.isArray(publicEvents) || publicEvents.length === 0) return undefined;
  return publicEvents.slice(0, 50).map((ev, idx) => ({
    id: String(ev?.id || `pub-ev-${idx + 1}`).slice(0, 80),
    sequence: typeof ev?.sequence === 'number' ? ev.sequence : idx + 1,
    type: (ev?.type || 'atualizacao') as ServerDemandEvent['type'],
    authorRole: (ev?.authorRole || 'solicitante') as ServerDemandEvent['authorRole'],
    authorLabel:
      ev?.authorRole === 'diretoria' || ev?.authorRole === 'sistema'
        ? sanitizeHeaderString(ev.authorLabel || 'Diretoria CAMBLU', 120)
        : '[REDACTED]',
    title: redactServerText(String(ev?.title || '').slice(0, 200), knownIdentifiers),
    message: redactServerText(String(ev?.message || '').slice(0, 4000), knownIdentifiers),
    ...(Array.isArray(ev?.requestedItems) && ev.requestedItems.length > 0
      ? {
          requestedItems: ev.requestedItems
            .slice(0, 12)
            .map((item) => redactServerText(String(item || '').slice(0, 240), knownIdentifiers)),
        }
      : {}),
    ...(ev?.dueDate ? { dueDate: String(ev.dueDate).slice(0, 32) } : {}),
    ...(ev?.resultingStatus ? { resultingStatus: ev.resultingStatus } : {}),
    createdAt: String(ev?.createdAt || nowIso).slice(0, 40),
  }));
}

export function createDemandAccessHelpers(deps: {
  db: Firestore;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  getMulherSigningKeyHex: () => Promise<string>;
}) {
  const { db, verifyBearerToken, getMulherSigningKeyHex } = deps;

  async function findDemandById(demandId: string): Promise<{
    ref: FirebaseFirestore.DocumentReference;
    snap: FirebaseFirestore.DocumentSnapshot;
    isConfidentialCollection: boolean;
  } | null> {
    const regularRef = db.collection('demands').doc(demandId);
    const regularSnap = await regularRef.get();
    if (regularSnap.exists) {
      return { ref: regularRef, snap: regularSnap, isConfidentialCollection: false };
    }
    const confidentialRef = db.collection('confidentialDemands').doc(demandId);
    const confidentialSnap = await confidentialRef.get();
    if (confidentialSnap.exists) {
      return { ref: confidentialRef, snap: confidentialSnap, isConfidentialCollection: true };
    }
    return null;
  }

  async function resolveDemandCaller(
    req: Request,
    demand: ServerDemandDoc,
    creds?: { protocolNumber?: unknown; accessKey?: unknown },
  ): Promise<DemandCallerRole | null> {
    const decoded = await verifyBearerToken(req);
    if (decoded) {
      const access = await resolveAdminAccess(db, decoded);
      if (access.isAdmin && (!demand.confidential || access.canAccessCambluMulher)) {
        return 'admin';
      }
      const isOwnerOrParticipant =
        (demand.trackingMode === 'account' && demand.ownerUid && decoded.uid === demand.ownerUid) ||
        (Array.isArray(demand.participantUids) && demand.participantUids.includes(decoded.uid));
      if (isOwnerOrParticipant) {
        return 'owner';
      }
    }
    if (creds?.accessKey) {
      const keyStr = String(creds.accessKey);
      const reqProto = creds.protocolNumber ? normalizeProtocolNumber(creds.protocolNumber) : '';
      if (
        demand.trackingMode === 'anonymous' &&
        (!reqProto || reqProto === demand.protocolNumber) &&
        verifyAccessKeyServer(demand.protocolNumber, keyStr, demand.accessKeyHash)
      ) {
        return 'anonymous';
      }
      if (Array.isArray(demand.mergedAccessCredentials)) {
        const matched = demand.mergedAccessCredentials.some(
          (cred) =>
            (!reqProto || reqProto === cred.protocolNumber || reqProto === demand.protocolNumber) &&
            verifyAccessKeyServer(cred.protocolNumber, keyStr, cred.accessKeyHash),
        );
        if (matched) return 'anonymous';
      }
    }
    return null;
  }

  async function ensureMulherUnlockedForAdmin(
    req: Request,
    role: DemandCallerRole | null,
    demand: ServerDemandDoc,
  ): Promise<{ ok: boolean; error?: string; access?: AdminAccessResolution }> {
    if (role !== 'admin' || !demand.confidential) {
      return { ok: true };
    }
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
      return { ok: false, error: 'Acesso restrito às diretoras autorizadas para o canal CAMBLU Mulher.' };
    }
    const secretHex = await getMulherSigningKeyHex();
    if (!verifyMulherUnlockToken(req.header('x-mulher-unlock-token'), decoded.uid, secretHex)) {
      return {
        ok: false,
        error: 'Desbloqueie o canal CAMBLU Mulher com o PIN de 6 dígitos no painel antes desta operação.',
      };
    }
    return { ok: true, access };
  }

  return {
    findDemandById,
    resolveDemandCaller,
    ensureMulherUnlockedForAdmin,
  };
}
