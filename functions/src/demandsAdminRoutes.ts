import { randomUUID } from 'node:crypto';
import { AI_MODELS, AI_THINKING_LEVELS } from './aiModels.js';
import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import {
  buildServerPublicDiaryEntry,
  formatProtocolNumber,
  normalizeStoredDemand,
  redactServerText,
  sanitizeDemandForClient,
  VALID_DEMAND_STATUSES,
  VALID_DEMAND_TOPICS,
  type ServerDemandDoc,
  type ServerDemandEvent,
  type ServerDemandStatus,
  type ServerDemandTopic,
  type ServerPublicDiaryEvent,
} from './demands.js';
import {
  collectDemandKnownIdentifiers,
  createDemandAccessHelpers,
  sanitizePublicDiaryEvents,
} from './demandsHelpers.js';
import type { SendTransactionalEmailParams } from './emailService.js';
import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';
import { resolveAdminAccess } from './governance.js';
import {
  createAdminRouteRateLimiter,
  createAiHeavyRouteRateLimiter,
  createStrictPinAndLookupLimiter,
  type EnforceRateLimitFn,
} from './rateLimiters.js';
import {
  AppHttpError,
  installAsyncErrorWrapper,
  isValidEmailStrict,
  isValidFirestoreDocId,
  resolveSafeHttpError,
  sanitizeHeaderString,
  stripMarkdownCodeFence,
  verifyMulherUnlockToken,
} from './securityHelpers.js';

export function createDemandsAdminRouter(deps: {
  db: Firestore;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
  getServerGeminiAuth: () => GeminiAuthInput;
  getMulherSigningKeyHex: () => Promise<string>;
  resolveSiteOrigin: (req: Request) => string;
  sendEmailBestEffort: (params: SendTransactionalEmailParams, timeoutMs?: number) => Promise<boolean>;
}): Router {
  const {
    db,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
    getMulherSigningKeyHex,
    resolveSiteOrigin,
    sendEmailBestEffort,
  } = deps;

  const router = installAsyncErrorWrapper(Router());
  const adminLimiter = createAdminRouteRateLimiter();
  const aiHeavyLimiter = createAiHeavyRouteRateLimiter();
  const strictLookupLimiter = createStrictPinAndLookupLimiter();
  const { findDemandById, ensureMulherUnlockedForAdmin } = createDemandAccessHelpers({
    db,
    verifyBearerToken,
    getMulherSigningKeyHex,
  });

  // Lista relatos sigilosos do CAMBLU Mulher (exclusivo para diretora autorizada com PIN desbloqueado)
  router.get('/demands/confidential/list', strictLookupLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
      res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas do CAMBLU Mulher.' });
      return;
    }

    const allowed = await enforceRateLimit(`confList_${decoded.uid}`, 60, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de consultas atingido. Aguarde alguns instantes.' });
      return;
    }

    const secretHex = await getMulherSigningKeyHex();
    if (!verifyMulherUnlockToken(req.header('x-mulher-unlock-token'), decoded.uid, secretHex)) {
      res.status(403).json({ error: 'Desbloqueie o canal CAMBLU Mulher com o PIN antes de listar relatos.' });
      return;
    }

    try {
      const snap = await db.collection('confidentialDemands').get();
      const list = snap.docs
        .map((docSnap) => sanitizeDemandForClient(normalizeStoredDemand(docSnap.id, docSnap.data()), 'admin'))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      res.json({ ok: true, demands: list });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em GET /api/demands/confidential/list', {
        origin: 'functions -> /api/demands/confidential/list',
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível carregar os relatos do CAMBLU Mulher.' });
    }
  });

  // Despachos da diretoria (/back)
  router.post('/demands/:id/admin-action', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode despachar processos.' });
      return;
    }
    const allowed = await enforceRateLimit(`demandAdminAction_${decoded?.uid || 'admin'}`, 60, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de despachos atingido. Aguarde alguns instantes.' });
      return;
    }

    const demandId = String(req.params.id || '').trim();
    if (!isValidFirestoreDocId(demandId)) {
      res.status(400).json({ error: 'Identificador de processo inválido.' });
      return;
    }
    const {
      action,
      title,
      message,
      nextStatus,
      requestedItems,
      dueDate,
      notifyEmail,
      publishToDiary,
      publicSubject,
      publicDemandText,
      publicResolutionText,
      publicEvents,
    } = (req.body || {}) as {
      action?: 'update' | 'request' | 'finalize';
      title?: string;
      message?: string;
      nextStatus?: ServerDemandStatus;
      requestedItems?: string[];
      dueDate?: string;
      notifyEmail?: boolean;
      publishToDiary?: boolean;
      publicSubject?: string | null;
      publicDemandText?: string;
      publicResolutionText?: string;
      publicEvents?: ServerPublicDiaryEvent[];
    };

    if (!action || !['update', 'request', 'finalize'].includes(action)) {
      res.status(400).json({ error: 'Tipo de despacho administrativo inválido.' });
      return;
    }

    const cleanMessage = String(message || '').trim().slice(0, 4000);
    if (cleanMessage.length < 3) {
      res.status(400).json({ error: 'Escreva o texto da movimentação antes de enviar.' });
      return;
    }

    const cleanTitle =
      sanitizeHeaderString(title, 140) ||
      (action === 'request'
        ? 'Solicitação de Documentos / Informações'
        : action === 'finalize'
          ? 'Despacho Final e Conclusão'
          : 'Atualização de Tramitação');

    const cleanRequestedItems =
      action === 'request' && Array.isArray(requestedItems)
        ? requestedItems
            .map((item) => sanitizeHeaderString(item, 180))
            .filter(Boolean)
            .slice(0, 10)
        : undefined;

    const cleanDueDate =
      action === 'request' && typeof dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dueDate.trim())
        ? dueDate.trim()
        : undefined;

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap } = found;

      const preCheckDemand = normalizeStoredDemand(snap.id, snap.data()!);
      if (preCheckDemand.confidential && !access.canAccessCambluMulher) {
        res.status(403).json({ error: 'Sem permissão para despachar relatos do CAMBLU Mulher.' });
        return;
      }
      const unlockCheck = await ensureMulherUnlockedForAdmin(req, 'admin', preCheckDemand);
      if (!unlockCheck.ok) {
        res.status(403).json({ error: unlockCheck.error });
        return;
      }

      const nowIso = new Date().toISOString();
      const newEventId = `evt-${randomUUID().slice(0, 10)}`;
      let updatedDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(demandRef);
        if (!freshSnap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
        const knownIdentifiers = collectDemandKnownIdentifiers(fresh);

        let resolvedStatus: ServerDemandStatus;
        if (action === 'request') {
          resolvedStatus = 'aguardando_usuario';
        } else if (action === 'finalize') {
          resolvedStatus = 'finalizada';
        } else {
          resolvedStatus =
            nextStatus && VALID_DEMAND_STATUSES.includes(nextStatus) && nextStatus !== 'finalizada'
              ? nextStatus
              : 'em_analise';
        }

        const priorEvents =
          action === 'finalize'
            ? fresh.events.map((ev) => (ev.type === 'solicitacao' ? { ...ev, requestFulfilled: true } : ev))
            : fresh.events;

        const nextSequence = (priorEvents[priorEvents.length - 1]?.sequence || priorEvents.length) + 1;
        const authorLabel = fresh.confidential ? 'CAMBLU Mulher (Gestão)' : 'Diretoria CAMBLU';

        const adminEvent: ServerDemandEvent = {
          id: newEventId,
          sequence: nextSequence,
          type: action === 'request' ? 'solicitacao' : action === 'finalize' ? 'finalizacao' : 'atualizacao',
          authorRole: 'diretoria',
          authorLabel,
          title: cleanTitle,
          message: cleanMessage,
          ...(cleanRequestedItems && cleanRequestedItems.length > 0 ? { requestedItems: cleanRequestedItems } : {}),
          ...(cleanDueDate ? { dueDate: cleanDueDate } : {}),
          ...(action === 'request' ? { requestFulfilled: false } : {}),
          resultingStatus: resolvedStatus,
          notifiedByEmail: false,
          createdAt: nowIso,
        };

        const nextEvents = [...priorEvents, adminEvent];
        const pendingRequestCount = nextEvents.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled).length;
        const closedAt = action === 'finalize' ? nowIso : null;

        const requestedPublish = typeof publishToDiary === 'boolean' ? publishToDiary : Boolean(fresh.isPublic);
        if (requestedPublish && (fresh.confidential || !fresh.userAllowsPublic)) {
          if (typeof publishToDiary === 'boolean' && publishToDiary) {
            throw new AppHttpError(
              400,
              fresh.confidential
                ? 'Relatos sigilosos do CAMBLU Mulher não podem ser publicados no Diário Oficial.'
                : 'O solicitante não autorizou a publicação deste processo no Diário Oficial.',
            );
          }
        }
        const nextIsPublic = requestedPublish && !fresh.confidential && Boolean(fresh.userAllowsPublic);
        const cleanPubDemand =
          typeof publicDemandText === 'string' && publicDemandText.trim()
            ? redactServerText(publicDemandText.trim().slice(0, 4000), knownIdentifiers)
            : fresh.publicDemandText || redactServerText(fresh.message, knownIdentifiers);
        const cleanPubRes =
          typeof publicResolutionText === 'string' && publicResolutionText.trim()
            ? redactServerText(publicResolutionText.trim().slice(0, 4000), knownIdentifiers)
            : action === 'finalize'
              ? redactServerText(cleanMessage, knownIdentifiers)
              : fresh.publicResolutionText || null;
        const cleanPubSubject =
          typeof publicSubject === 'string' && publicSubject.trim()
            ? redactServerText(publicSubject.trim().slice(0, 300), knownIdentifiers)
            : fresh.publicSubject || null;
        const cleanPubEvents =
          sanitizePublicDiaryEvents(publicEvents, knownIdentifiers, nowIso) ?? fresh.publicEvents;
        const nextPublishedAt = nextIsPublic ? fresh.publishedAt || nowIso : null;

        updatedDemand = {
          ...fresh,
          status: resolvedStatus,
          events: nextEvents,
          pendingRequestCount,
          closedAt,
          isPublic: nextIsPublic,
          publicSubject: nextIsPublic ? cleanPubSubject : fresh.publicSubject || null,
          publicDemandText: nextIsPublic ? cleanPubDemand : fresh.publicDemandText || null,
          publicResolutionText: nextIsPublic ? cleanPubRes : fresh.publicResolutionText || null,
          ...(nextIsPublic && cleanPubEvents ? { publicEvents: cleanPubEvents } : {}),
          publishedAt: nextPublishedAt,
          updatedAt: nowIso,
        };

        tx.update(demandRef, {
          status: resolvedStatus,
          events: nextEvents,
          pendingRequestCount,
          closedAt,
          isPublic: nextIsPublic,
          publicSubject: updatedDemand.publicSubject ?? null,
          publicDemandText: updatedDemand.publicDemandText,
          publicResolutionText: updatedDemand.publicResolutionText,
          ...(updatedDemand.publicEvents ? { publicEvents: updatedDemand.publicEvents } : {}),
          publishedAt: nextPublishedAt,
          updatedAt: nowIso,
        });

        const diaryRef = db.collection('publicDiary').doc(demandId);
        if (nextIsPublic) {
          tx.set(diaryRef, buildServerPublicDiaryEntry(updatedDemand));
        } else {
          tx.delete(diaryRef);
        }
      });

      const emailTargets = Array.from(
        new Set(
          [updatedDemand.senderEmail, ...(updatedDemand.participantEmails || [])]
            .filter((e): e is string => typeof e === 'string' && isValidEmailStrict(e.trim().toLowerCase()))
            .map((e) => e.trim().toLowerCase()),
        ),
      );
      let notifiedByEmail = false;
      if (notifyEmail && emailTargets.length > 0) {
        const siteOrigin = resolveSiteOrigin(req);
        const trackUrl = `${siteOrigin}/demandas?aba=acompanhar&protocolo=${encodeURIComponent(updatedDemand.protocolNumber)}`;
        const actionHeading =
          action === 'request'
            ? 'Solicitação de documentos ou resposta no seu processo'
            : action === 'finalize'
              ? 'Seu processo foi finalizado pela diretoria'
              : 'Nova atualização no seu processo';

        const buildMailPayload = (recipientEmail: string) =>
          updatedDemand.confidential
            ? {
                to: recipientEmail,
                subject: `[CAMBLU Mulher — Sigiloso] Nova atualização no protocolo ${updatedDemand.protocolNumber}`,
                text: [
                  'Olá!',
                  '',
                  `O protocolo sigiloso ${updatedDemand.protocolNumber} recebeu uma nova movimentação da coordenação do CAMBLU Mulher.`,
                  '',
                  'Por proteção ao sigilo deste atendimento, o conteúdo das mensagens e solicitações não é incluído no e-mail.',
                  `Acesse com segurança diretamente pelo portal: ${trackUrl}`,
                ].join('\n'),
              }
            : {
                to: recipientEmail,
                subject: `[CAMBLU ${updatedDemand.protocolNumber}] ${actionHeading}`,
                text: [
                  'Olá!',
                  '',
                  `${actionHeading}:`,
                  `Protocolo: ${updatedDemand.protocolNumber}`,
                  `Tópico: ${updatedDemand.topic}`,
                  `Movimentação: ${cleanTitle}`,
                  '',
                  cleanMessage,
                  cleanRequestedItems && cleanRequestedItems.length > 0
                    ? `\nItens solicitados:\n- ${cleanRequestedItems.join('\n- ')}`
                    : null,
                  cleanDueDate ? `\nPrazo sugerido: ${cleanDueDate}` : null,
                  '',
                  action === 'finalize'
                    ? `Você já pode avaliar o atendimento ou solicitar revisão diretamente pelo portal: ${trackUrl}`
                    : `Acompanhe e interaja diretamente pelo portal: ${trackUrl}`,
                ]
                  .filter((line) => line !== null)
                  .join('\n'),
              };

        const sendResults: boolean[] = [];
        for (let i = 0; i < emailTargets.length; i += 5) {
          const chunk = emailTargets.slice(i, i + 5);
          const chunkRes = await Promise.all(chunk.map((em) => sendEmailBestEffort(buildMailPayload(em))));
          sendResults.push(...chunkRes);
        }
        notifiedByEmail = sendResults.some(Boolean);

        if (notifiedByEmail) {
          const markedEvents = updatedDemand.events.map((ev) =>
            ev.id === newEventId ? { ...ev, notifiedByEmail: true } : ev,
          );
          updatedDemand = { ...updatedDemand, events: markedEvents };
          await demandRef.update({ events: markedEvents }).catch(() => undefined);
        }
      }

      res.json({
        ok: true,
        eventId: newEventId,
        notifiedByEmail,
        demand: sanitizeDemandForClient(updatedDemand, 'admin'),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/admin-action', {
        origin: 'functions -> /api/demands/:id/admin-action',
        demandId,
        action,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível registrar a movimentação.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Edição de evento/movimentação registrada no processo pela diretoria (/back)
  router.post('/demands/:id/events/:eventId/update', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode editar eventos do processo.' });
      return;
    }

    const allowed = await enforceRateLimit(`demandEvUpdate_${decoded?.uid || 'admin'}`, 60, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de edições atingido. Aguarde alguns instantes.' });
      return;
    }

    const demandId = String(req.params.id || '').trim();
    const eventId = String(req.params.eventId || '').trim();
    if (!isValidFirestoreDocId(demandId) || !eventId || eventId.length > 128) {
      res.status(400).json({ error: 'Identificadores inválidos.' });
      return;
    }
    const { title, message, dueDate, requestedItems } = (req.body || {}) as {
      title?: string;
      message?: string;
      dueDate?: string | null;
      requestedItems?: string[];
    };

    const cleanTitle = sanitizeHeaderString(title || '', 160);
    const cleanMessage = String(message || '').trim().slice(0, 4000);
    if (cleanTitle.length < 2 || cleanMessage.length < 2) {
      res.status(400).json({ error: 'Informe um título e uma descrição válidos para o evento.' });
      return;
    }
    const cleanDueDate = dueDate ? sanitizeHeaderString(dueDate, 32) : undefined;
    const cleanItems = Array.isArray(requestedItems)
      ? requestedItems.map((i) => sanitizeHeaderString(i, 200)).filter(Boolean).slice(0, 12)
      : undefined;

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap: preSnap } = found;
      const preDemand = normalizeStoredDemand(preSnap.id, preSnap.data()!);
      if (preDemand.confidential && !access.canAccessCambluMulher) {
        res.status(403).json({ error: 'Sem permissão para editar eventos deste processo sigiloso.' });
        return;
      }
      const unlockCheck = await ensureMulherUnlockedForAdmin(req, 'admin', preDemand);
      if (!unlockCheck.ok) {
        res.status(403).json({ error: unlockCheck.error });
        return;
      }

      const nowIso = new Date().toISOString();
      let updatedDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const snap = await tx.get(demandRef);
        if (!snap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(snap.id, snap.data()!);
        const knownIdentifiers = collectDemandKnownIdentifiers(fresh);

        let foundEv = false;
        const nextEvents = fresh.events.map((ev) => {
          if (ev.id !== eventId) return ev;
          foundEv = true;
          const nextEv: ServerDemandEvent = {
            ...ev,
            title: cleanTitle,
            message: cleanMessage,
          };
          if (dueDate === null || cleanDueDate === '') {
            delete nextEv.dueDate;
          } else if (cleanDueDate) {
            nextEv.dueDate = cleanDueDate;
          }
          if (requestedItems !== undefined) {
            if (cleanItems && cleanItems.length > 0) {
              nextEv.requestedItems = cleanItems;
            } else {
              delete nextEv.requestedItems;
            }
          }
          return nextEv;
        });

        if (!foundEv) {
          throw new AppHttpError(404, 'Evento não encontrado nos autos deste processo.');
        }

        const nextPublicEvents = Array.isArray(fresh.publicEvents)
          ? fresh.publicEvents.map((pubEv) => {
              const matched = nextEvents.find((e) => e.id === pubEv.id);
              if (!matched || matched.id !== eventId) return pubEv;
              return {
                ...pubEv,
                title: redactServerText(matched.title, knownIdentifiers),
                message: redactServerText(matched.message, knownIdentifiers),
                ...(matched.requestedItems
                  ? {
                      requestedItems: matched.requestedItems.map((i) => redactServerText(i, knownIdentifiers)),
                    }
                  : {}),
                ...(matched.dueDate ? { dueDate: matched.dueDate } : {}),
              };
            })
          : undefined;

        updatedDemand = {
          ...fresh,
          events: nextEvents,
          ...(nextPublicEvents ? { publicEvents: nextPublicEvents } : {}),
          updatedAt: nowIso,
        };

        tx.update(demandRef, {
          events: nextEvents,
          ...(nextPublicEvents ? { publicEvents: nextPublicEvents } : {}),
          updatedAt: nowIso,
        });

        if (!fresh.confidential && fresh.isPublic) {
          tx.set(db.collection('publicDiary').doc(demandId), buildServerPublicDiaryEntry(updatedDemand));
        }
      });

      res.json({ ok: true, demand: sanitizeDemandForClient(updatedDemand, 'admin') });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/events/:eventId/update', {
        origin: 'functions -> /api/demands/:id/events/:eventId/update',
        demandId,
        eventId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível editar o evento.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Exclusão de evento/movimentação registrada no processo pela diretoria (/back)
  router.post('/demands/:id/events/:eventId/delete', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode excluir eventos do processo.' });
      return;
    }

    const allowed = await enforceRateLimit(`demandEvDelete_${decoded?.uid || 'admin'}`, 40, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de exclusões atingido. Aguarde alguns instantes.' });
      return;
    }

    const demandId = String(req.params.id || '').trim();
    const eventId = String(req.params.eventId || '').trim();
    if (!isValidFirestoreDocId(demandId) || !eventId || eventId.length > 128) {
      res.status(400).json({ error: 'Identificadores inválidos.' });
      return;
    }

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap: preSnap } = found;
      const preDemand = normalizeStoredDemand(preSnap.id, preSnap.data()!);
      if (preDemand.confidential && !access.canAccessCambluMulher) {
        res.status(403).json({ error: 'Sem permissão para excluir eventos deste processo sigiloso.' });
        return;
      }
      const unlockCheck = await ensureMulherUnlockedForAdmin(req, 'admin', preDemand);
      if (!unlockCheck.ok) {
        res.status(403).json({ error: unlockCheck.error });
        return;
      }

      const nowIso = new Date().toISOString();
      let updatedDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const snap = await tx.get(demandRef);
        if (!snap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(snap.id, snap.data()!);

        const targetEv = fresh.events.find((ev) => ev.id === eventId);
        if (!targetEv) {
          throw new AppHttpError(404, 'Evento não encontrado nos autos deste processo.');
        }
        if (fresh.events.length <= 1 || targetEv.type === 'abertura') {
          throw new AppHttpError(400, 'Não é possível excluir a autuação inicial do processo.');
        }

        const nextEvents = fresh.events
          .filter((ev) => ev.id !== eventId)
          .map((ev, idx) => ({ ...ev, sequence: idx + 1 }));
        const pendingRequestCount = nextEvents.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled).length;
        const hasFinalization = nextEvents.some((ev) => ev.type === 'finalizacao');
        const nextStatus: ServerDemandStatus =
          fresh.status === 'finalizada' && !hasFinalization ? 'em_analise' : fresh.status;
        const nextClosedAt = nextStatus === 'finalizada' ? fresh.closedAt || nowIso : null;
        const nextPublicEvents = Array.isArray(fresh.publicEvents)
          ? fresh.publicEvents
              .filter((ev) => ev.id !== eventId)
              .map((ev, idx) => ({ ...ev, sequence: idx + 1 }))
          : undefined;

        updatedDemand = {
          ...fresh,
          status: nextStatus,
          closedAt: nextClosedAt,
          pendingRequestCount,
          events: nextEvents,
          ...(nextPublicEvents ? { publicEvents: nextPublicEvents } : {}),
          updatedAt: nowIso,
        };

        tx.update(demandRef, {
          status: nextStatus,
          closedAt: nextClosedAt,
          pendingRequestCount,
          events: nextEvents,
          ...(nextPublicEvents ? { publicEvents: nextPublicEvents } : {}),
          updatedAt: nowIso,
        });

        if (!fresh.confidential && fresh.isPublic) {
          tx.set(db.collection('publicDiary').doc(demandId), buildServerPublicDiaryEntry(updatedDemand));
        }
      });

      res.json({ ok: true, demand: sanitizeDemandForClient(updatedDemand, 'admin') });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/events/:eventId/delete', {
        origin: 'functions -> /api/demands/:id/events/:eventId/delete',
        demandId,
        eventId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível excluir o evento.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Unifica múltiplas demandas sobre o mesmo assunto em um único processo
  router.post('/demands/merge', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode unificar demandas.' });
      return;
    }
    const allowed = await enforceRateLimit(`demandMerge_${decoded.uid}`, 20, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de unificações atingido. Aguarde alguns instantes.' });
      return;
    }

    const {
      targetId,
      sourceIds,
      unifiedSubject,
      unifiedTurma,
      mergeNote,
      notifyParticipants,
    } = (req.body || {}) as {
      targetId?: string;
      sourceIds?: string[];
      unifiedSubject?: string;
      unifiedTurma?: string | null;
      mergeNote?: string;
      notifyParticipants?: boolean;
    };

    const cleanTargetId = String(targetId || '').trim();
    const cleanSourceIds = Array.from(
      new Set((Array.isArray(sourceIds) ? sourceIds : []).map((id) => String(id || '').trim()).filter(Boolean)),
    ).filter((id) => id !== cleanTargetId);

    if (
      !isValidFirestoreDocId(cleanTargetId) ||
      cleanSourceIds.length === 0 ||
      cleanSourceIds.length > 20 ||
      cleanSourceIds.some((sid) => !isValidFirestoreDocId(sid))
    ) {
      res.status(400).json({ error: 'Selecione um processo principal e ao menos uma demanda de origem válida (máx. 20).' });
      return;
    }

    try {
      const preTarget = await findDemandById(cleanTargetId);
      if (!preTarget) {
        res.status(404).json({ error: 'Processo principal selecionado não encontrado.' });
        return;
      }
      const targetColName = preTarget.isConfidentialCollection ? 'confidentialDemands' : 'demands';
      const targetDocPre = normalizeStoredDemand(preTarget.snap.id, preTarget.snap.data()!);

      if (targetDocPre.confidential) {
        const unlockCheck = await ensureMulherUnlockedForAdmin(req, 'admin', targetDocPre);
        if (!unlockCheck.ok) {
          res.status(403).json({ error: unlockCheck.error });
          return;
        }
      }

      const nowIso = new Date().toISOString();
      const colRef = db.collection(targetColName);
      let unifiedDemand!: ServerDemandDoc;
      const mergedSourceIdsUpdated: string[] = [];

      await db.runTransaction(async (tx) => {
        mergedSourceIdsUpdated.length = 0;
        const targetRef = colRef.doc(cleanTargetId);
        const sourceRefs = cleanSourceIds.map((sid) => colRef.doc(sid));
        const [targetSnap, ...sourceSnaps] = await Promise.all([
          tx.get(targetRef),
          ...sourceRefs.map((ref) => tx.get(ref)),
        ]);

        if (!targetSnap.exists) {
          throw new AppHttpError(404, 'Processo principal não encontrado.');
        }
        const target = normalizeStoredDemand(targetSnap.id, targetSnap.data()!);
        if (target.mergedIntoId) {
          throw new AppHttpError(400, `O protocolo ${target.protocolNumber} já foi unificado em outro processo.`);
        }

        const sources: ServerDemandDoc[] = [];
        for (const sSnap of sourceSnaps) {
          if (!sSnap.exists) {
            throw new AppHttpError(400, 'Uma ou mais demandas selecionadas não pertencem ao mesmo canal ou não existem.');
          }
          const src = normalizeStoredDemand(sSnap.id, sSnap.data()!);
          if (src.mergedIntoId) {
            throw new AppHttpError(400, `A demanda ${src.protocolNumber} já foi unificada anteriormente.`);
          }
          if (src.confidential !== target.confidential) {
            throw new AppHttpError(400, 'Relatos sigilosos CAMBLU Mulher não podem ser misturados com demandas regulares.');
          }
          sources.push(src);
        }

        const uidSet = new Set<string>();
        const emailSet = new Set<string>();
        const credsMap = new Map<string, { protocolNumber: string; accessKeyHash: string }>();
        const mergedProtoSet = new Set<string>(target.mergedProtocols || []);
        const mergedIdSet = new Set<string>(target.mergedSourceIds || []);

        const collectParticipants = (d: ServerDemandDoc) => {
          if (d.trackingMode === 'account' && d.ownerUid) uidSet.add(d.ownerUid);
          for (const uid of d.participantUids || []) uidSet.add(uid);
          if (!d.anonymous && d.senderEmail && isValidEmailStrict(d.senderEmail.trim().toLowerCase())) {
            emailSet.add(d.senderEmail.trim().toLowerCase());
          }
          for (const em of d.participantEmails || []) {
            if (isValidEmailStrict(em.trim().toLowerCase())) emailSet.add(em.trim().toLowerCase());
          }
          if (d.accessKeyHash) {
            credsMap.set(d.protocolNumber, { protocolNumber: d.protocolNumber, accessKeyHash: d.accessKeyHash });
          }
          for (const c of d.mergedAccessCredentials || []) {
            credsMap.set(c.protocolNumber, c);
          }
        };

        collectParticipants(target);
        for (const src of sources) {
          collectParticipants(src);
          mergedProtoSet.add(src.protocolNumber);
          mergedIdSet.add(src.id);
          for (const p of src.mergedProtocols || []) mergedProtoSet.add(p);
          for (const sid of src.mergedSourceIds || []) mergedIdSet.add(sid);
        }

        const taggedTargetEvents = target.events.map((ev) => ({
          ...ev,
          sourceProtocolNumber: ev.sourceProtocolNumber || target.protocolNumber,
        }));
        const taggedSourceEvents = sources.flatMap((src) =>
          src.events.map((ev) => ({
            ...ev,
            id: `${src.id}-${ev.id}`.slice(0, 64),
            sourceProtocolNumber: ev.sourceProtocolNumber || src.protocolNumber,
          })),
        );

        const cleanNote = String(mergeNote || '').trim().slice(0, 1500);
        const mergeAuditEvent: ServerDemandEvent = {
          id: `evt-${randomUUID().slice(0, 10)}`,
          sequence: 999999,
          type: 'atualizacao',
          authorRole: 'diretoria',
          authorLabel: target.confidential ? 'CAMBLU Mulher (Gestão)' : 'Diretoria CAMBLU',
          title: `Unificação de Processos (${sources.map((s) => s.protocolNumber).join(', ')})`,
          message: cleanNote
            ? `${cleanNote}\n\nProtocolos unificados sob ${target.protocolNumber}: ${sources.map((s) => s.protocolNumber).join(', ')}.`
            : `Demandas sobre o mesmo assunto unificadas pela gestão neste protocolo único (${target.protocolNumber}). Todos os solicitantes mantêm acesso completo para acompanhar as movimentações.\n\nProtocolos incorporados: ${sources.map((s) => s.protocolNumber).join(', ')}.`,
          createdAt: nowIso,
        };

        const combinedEvents = [...taggedTargetEvents, ...taggedSourceEvents, mergeAuditEvent]
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((ev, idx) => ({ ...ev, sequence: idx + 1 }));

        const anyOpen = [target, ...sources].some((d) => d.status !== 'finalizada');
        const resolvedStatus: ServerDemandStatus =
          target.status === 'finalizada' && anyOpen
            ? 'em_analise'
            : target.status === 'recebida'
              ? 'em_analise'
              : target.status;

        const nextSubject = sanitizeHeaderString(unifiedSubject ?? target.subject ?? '', 140) || target.subject || null;
        const nextTurma =
          unifiedTurma === null
            ? null
            : typeof unifiedTurma === 'string' && unifiedTurma.trim()
              ? sanitizeHeaderString(unifiedTurma, 16).replace(/\D+/g, '') || null
              : target.turma || null;

        const pendingRequestCount = combinedEvents.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled).length;
        const participantUids = Array.from(uidSet);
        const participantEmails = Array.from(emailSet);
        const mergedProtocols = Array.from(mergedProtoSet);
        const mergedSourceIds = Array.from(mergedIdSet);
        const mergedAccessCredentials = Array.from(credsMap.values());

        unifiedDemand = {
          ...target,
          subject: nextSubject,
          turma: nextTurma,
          status: resolvedStatus,
          closedAt: resolvedStatus === 'finalizada' ? target.closedAt || nowIso : null,
          events: combinedEvents,
          pendingRequestCount,
          participantUids,
          participantEmails,
          mergedProtocols,
          mergedSourceIds,
          mergedAccessCredentials,
          updatedAt: nowIso,
        };

        tx.update(targetRef, {
          subject: nextSubject,
          turma: nextTurma,
          status: resolvedStatus,
          closedAt: unifiedDemand.closedAt,
          events: combinedEvents,
          pendingRequestCount,
          participantUids,
          participantEmails,
          mergedProtocols,
          mergedSourceIds,
          mergedAccessCredentials,
          updatedAt: nowIso,
        });

        for (const src of sources) {
          mergedSourceIdsUpdated.push(src.id);
          tx.update(colRef.doc(src.id), {
            mergedIntoId: cleanTargetId,
            mergedIntoProtocol: target.protocolNumber,
            status: 'finalizada',
            isPublic: false,
            closedAt: nowIso,
            updatedAt: nowIso,
          });
          if (!target.confidential) {
            tx.delete(db.collection('publicDiary').doc(src.id));
          }
        }

        if (!target.confidential && unifiedDemand.isPublic) {
          tx.set(db.collection('publicDiary').doc(cleanTargetId), buildServerPublicDiaryEntry(unifiedDemand));
        }
      });

      let notifiedCount = 0;
      if (notifyParticipants && (unifiedDemand.participantEmails?.length || 0) > 0) {
        const siteOrigin = resolveSiteOrigin(req);
        const trackUrl = `${siteOrigin}/demandas?aba=acompanhar&protocolo=${encodeURIComponent(unifiedDemand.protocolNumber)}`;
        const emails = unifiedDemand.participantEmails || [];
        for (let i = 0; i < emails.length; i += 5) {
          const chunk = emails.slice(i, i + 5);
          const sentFlags = await Promise.all(
            chunk.map((em) =>
              sendEmailBestEffort(
                unifiedDemand.confidential
                  ? {
                      to: em,
                      subject: `[CAMBLU Mulher — Sigiloso] Atualização de protocolo (${unifiedDemand.protocolNumber})`,
                      text: [
                        'Olá!',
                        '',
                        `Sua manifestação foi reunida sob o protocolo principal ${unifiedDemand.protocolNumber}.`,
                        'Por sigilo, acompanhe diretamente pelo portal usando suas credenciais:',
                        trackUrl,
                      ].join('\n'),
                    }
                  : {
                      to: em,
                      subject: `[CAMBLU ${unifiedDemand.protocolNumber}] Demandas unificadas em um único processo`,
                      text: [
                        'Olá!',
                        '',
                        `A diretoria do CAMBLU reuniu as demandas sobre o mesmo assunto no processo principal ${unifiedDemand.protocolNumber}${unifiedDemand.subject ? ` (${unifiedDemand.subject})` : ''}.`,
                        '',
                        'Você continua com acesso completo ao histórico, anexos e novas respostas da diretoria diretamente pelo portal:',
                        trackUrl,
                      ].join('\n'),
                    },
              ),
            ),
          );
          notifiedCount += sentFlags.filter(Boolean).length;
        }
      }

      res.json({
        ok: true,
        demand: sanitizeDemandForClient(unifiedDemand, 'admin'),
        mergedSourceIds: mergedSourceIdsUpdated,
        notifiedCount,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/merge', {
        origin: 'functions -> /api/demands/merge',
        targetId: cleanTargetId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível unificar as demandas.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Cadastro manual de demanda pela diretoria (/back)
  router.post('/demands/admin-create', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!decoded || !access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode cadastrar demandas manualmente.' });
      return;
    }
    const allowed = await enforceRateLimit(`demandAdminCreate_${decoded.uid}`, 40, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de cadastros atingido. Aguarde alguns instantes.' });
      return;
    }

    const {
      topic,
      subject,
      turma,
      senderName,
      senderEmail,
      anonymous,
      status,
      message,
      resolutionMessage,
      isPublic,
      publicDemandText,
      publicResolutionText,
    } = (req.body || {}) as {
      topic?: string;
      subject?: string;
      turma?: string;
      senderName?: string;
      senderEmail?: string;
      anonymous?: boolean;
      status?: ServerDemandStatus;
      message?: string;
      resolutionMessage?: string;
      isPublic?: boolean;
      publicDemandText?: string;
      publicResolutionText?: string;
    };

    if (!topic || !VALID_DEMAND_TOPICS.includes(topic as ServerDemandTopic) || !message || message.trim().length < 5) {
      res.status(400).json({ error: 'Tópico ou descrição inválidos (mínimo 5 caracteres).' });
      return;
    }

    const typedTopic = topic as ServerDemandTopic;
    const isConfidential = typedTopic === 'CAMBLU Mulher';
    if (isConfidential) {
      if (!access.canAccessCambluMulher) {
        res.status(403).json({ error: 'Sem permissão para criar registros no canal CAMBLU Mulher.' });
        return;
      }
      const secretHex = await getMulherSigningKeyHex();
      if (!verifyMulherUnlockToken(req.header('x-mulher-unlock-token'), decoded.uid, secretHex)) {
        res.status(403).json({ error: 'Desbloqueie o canal CAMBLU Mulher com o PIN antes desta operação.' });
        return;
      }
    }
    const isAnon = Boolean(anonymous) || (!senderName?.trim() && !senderEmail?.trim());
    const cleanSenderName = isAnon ? null : sanitizeHeaderString(senderName, 140) || null;
    const cleanSenderEmail = isAnon ? null : sanitizeHeaderString(senderEmail, 160).toLowerCase() || null;
    const cleanSubject = sanitizeHeaderString(subject, 140) || null;
    const cleanTurma = sanitizeHeaderString(turma, 16).replace(/\D+/g, '') || null;
    const cleanMessage = message.trim().slice(0, 4000);
    const resolvedStatus: ServerDemandStatus =
      status && VALID_DEMAND_STATUSES.includes(status) ? status : 'recebida';
    const cleanResolution = String(resolutionMessage || '').trim().slice(0, 4000);

    const nowIso = new Date().toISOString();
    const year = new Date().getFullYear();
    const id = `dem-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;

    try {
      const counterRef = db.collection('systemCounters').doc(`demands_${year}`);
      const demandRef = db.collection(isConfidential ? 'confidentialDemands' : 'demands').doc(id);
      let createdDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const counterSnap = await tx.get(counterRef);
        const nextSeq = ((counterSnap.data()?.seq as number | undefined) || 0) + 1;
        const protocolNumber = formatProtocolNumber(year, nextSeq);

        const events: ServerDemandEvent[] = [
          {
            id: `evt-${randomUUID().slice(0, 10)}`,
            sequence: 1,
            type: 'abertura',
            authorRole: 'diretoria',
            authorLabel: isConfidential ? 'CAMBLU Mulher (Registro Interno)' : 'Diretoria CAMBLU (Registro Manual)',
            title: 'Autuação Manual pela Gestão',
            message: cleanMessage,
            resultingStatus: resolvedStatus === 'finalizada' ? 'em_analise' : resolvedStatus,
            createdAt: nowIso,
          },
        ];

        if (resolvedStatus === 'finalizada') {
          events.push({
            id: `evt-${randomUUID().slice(0, 10)}`,
            sequence: 2,
            type: 'finalizacao',
            authorRole: 'diretoria',
            authorLabel: isConfidential ? 'CAMBLU Mulher (Gestão)' : 'Diretoria CAMBLU',
            title: 'Demanda resolvida',
            message: cleanResolution || 'Demanda registrada como resolvida pela gestão do CAMBLU.',
            resultingStatus: 'finalizada',
            createdAt: nowIso,
          });
        }

        const publish = !isConfidential && Boolean(isPublic);
        if (isConfidential && Boolean(isPublic)) {
          throw new AppHttpError(400, 'Relatos sigilosos do CAMBLU Mulher não podem ser publicados no Diário Oficial.');
        }
        const cleanPubDemand =
          typeof publicDemandText === 'string' && publicDemandText.trim()
            ? redactServerText(publicDemandText.trim().slice(0, 4000), [cleanSenderName, cleanSenderEmail])
            : redactServerText(cleanMessage, [cleanSenderName, cleanSenderEmail]);
        const cleanPubRes =
          typeof publicResolutionText === 'string' && publicResolutionText.trim()
            ? redactServerText(publicResolutionText.trim().slice(0, 4000), [cleanSenderName, cleanSenderEmail])
            : resolvedStatus === 'finalizada'
              ? redactServerText(cleanResolution || 'Demanda resolvida pela gestão do CAMBLU.', [
                  cleanSenderName,
                  cleanSenderEmail,
                ])
              : null;

        createdDemand = {
          id,
          protocolNumber,
          accessKeyHash: null,
          topic: typedTopic,
          subject: cleanSubject,
          status: resolvedStatus,
          trackingMode: 'anonymous',
          ownerUid: null,
          senderName: cleanSenderName,
          senderEmail: cleanSenderEmail,
          turma: cleanTurma,
          anonymous: isAnon,
          confidential: isConfidential,
          userAllowsPublic: publish,
          isPublic: publish,
          publicDemandText: publish ? cleanPubDemand : null,
          publicResolutionText: publish ? cleanPubRes : null,
          publishedAt: publish ? nowIso : null,
          message: cleanMessage,
          events,
          pendingRequestCount: 0,
          revisionCount: 0,
          evaluation: null,
          dispatchedEmail: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          closedAt: resolvedStatus === 'finalizada' ? nowIso : null,
        };

        tx.set(counterRef, { seq: nextSeq, year, updatedAt: nowIso }, { merge: true });
        tx.set(demandRef, createdDemand);

        if (publish) {
          tx.set(db.collection('publicDiary').doc(id), buildServerPublicDiaryEntry(createdDemand));
        }
      });

      res.json({ ok: true, demand: sanitizeDemandForClient(createdDemand, 'admin') });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/admin-create', {
        origin: 'functions -> /api/demands/admin-create',
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível cadastrar a demanda manualmente.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Publica, edita redação anonimizada [REDACTED] ou remove processo do Diário Oficial (/back)
  router.post('/demands/:id/diary', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode gerenciar o Diário Oficial.' });
      return;
    }
    const allowed = await enforceRateLimit(`demandDiary_${decoded?.uid || 'admin'}`, 40, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de publicações no Diário Oficial atingido.' });
      return;
    }

    const demandId = String(req.params.id || '').trim();
    if (!isValidFirestoreDocId(demandId)) {
      res.status(400).json({ error: 'Identificador de processo inválido.' });
      return;
    }
    const { isPublic, publicSubject, publicDemandText, publicResolutionText, publicEvents } = (req.body || {}) as {
      isPublic?: boolean;
      publicSubject?: string | null;
      publicDemandText?: string;
      publicResolutionText?: string | null;
      publicEvents?: ServerPublicDiaryEvent[];
    };

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap: preSnap } = found;
      const preDemand = normalizeStoredDemand(preSnap.id, preSnap.data()!);
      if (preDemand.confidential && !access.canAccessCambluMulher) {
        res.status(403).json({ error: 'Sem permissão para gerenciar este processo sigiloso.' });
        return;
      }
      const unlockCheck = await ensureMulherUnlockedForAdmin(req, 'admin', preDemand);
      if (!unlockCheck.ok) {
        res.status(403).json({ error: unlockCheck.error });
        return;
      }

      const nowIso = new Date().toISOString();
      let updatedDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const snap = await tx.get(demandRef);
        if (!snap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(snap.id, snap.data()!);
        const knownIdentifiers = collectDemandKnownIdentifiers(fresh);

        const nextIsPublic = Boolean(isPublic);
        if (nextIsPublic && (fresh.confidential || !fresh.userAllowsPublic)) {
          throw new AppHttpError(
            400,
            fresh.confidential
              ? 'Relatos sigilosos do CAMBLU Mulher não podem ser publicados no Diário Oficial.'
              : 'O solicitante não autorizou a publicação deste processo no Diário Oficial.',
          );
        }
        const nextPubDemand =
          typeof publicDemandText === 'string' && publicDemandText.trim()
            ? redactServerText(publicDemandText.trim().slice(0, 4000), knownIdentifiers)
            : fresh.publicDemandText || redactServerText(fresh.message, knownIdentifiers);
        const nextPubRes =
          publicResolutionText === null
            ? null
            : typeof publicResolutionText === 'string'
              ? redactServerText(publicResolutionText.trim().slice(0, 4000), knownIdentifiers) || null
              : fresh.publicResolutionText || null;

        const nextPubSubject =
          typeof publicSubject === 'string' && publicSubject.trim()
            ? redactServerText(publicSubject.trim().slice(0, 300), knownIdentifiers)
            : fresh.publicSubject || null;
        const nextPubEvents =
          sanitizePublicDiaryEvents(publicEvents, knownIdentifiers, nowIso) ?? fresh.publicEvents;

        updatedDemand = {
          ...fresh,
          isPublic: nextIsPublic,
          publicSubject: nextIsPublic ? nextPubSubject : fresh.publicSubject || null,
          publicDemandText: nextIsPublic ? nextPubDemand : fresh.publicDemandText || null,
          publicResolutionText: nextIsPublic ? nextPubRes : fresh.publicResolutionText || null,
          ...(nextIsPublic && nextPubEvents ? { publicEvents: nextPubEvents } : {}),
          publishedAt: nextIsPublic ? fresh.publishedAt || nowIso : null,
          updatedAt: nowIso,
        };

        tx.update(demandRef, {
          isPublic: nextIsPublic,
          publicSubject: updatedDemand.publicSubject ?? null,
          publicDemandText: updatedDemand.publicDemandText,
          publicResolutionText: updatedDemand.publicResolutionText,
          ...(updatedDemand.publicEvents ? { publicEvents: updatedDemand.publicEvents } : {}),
          publishedAt: updatedDemand.publishedAt,
          updatedAt: nowIso,
        });

        const diaryRef = db.collection('publicDiary').doc(demandId);
        if (nextIsPublic) {
          tx.set(diaryRef, buildServerPublicDiaryEntry(updatedDemand));
        } else {
          tx.delete(diaryRef);
        }
      });

      res.json({ ok: true, demand: sanitizeDemandForClient(updatedDemand, 'admin') });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/diary', {
        origin: 'functions -> /api/demands/:id/diary',
        demandId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível atualizar o Diário Oficial.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Geração assistida por IA da síntese do processo, autos e resolução com anonimização [REDACTED]
  router.post('/demands/redact-ai', aiHeavyLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode gerar publicações por IA.' });
      return;
    }

    const allowed = await enforceRateLimit(`demandsRedactAi_${decoded?.uid || 'admin'}`, 30, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de anonimizações por IA atingido. Aguarde alguns instantes.' });
      return;
    }

    const { subject, demandText, resolutionText, events, knownNames } = (req.body || {}) as {
      subject?: string;
      demandText?: string;
      resolutionText?: string;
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
      knownNames?: string[];
    };

    const cleanSubject = String(subject || '').trim().slice(0, 300);
    const cleanDemand = String(demandText || '').trim().slice(0, 4000);
    const cleanResolution = String(resolutionText || '').trim().slice(0, 4000);
    const cleanEvents = Array.isArray(events)
      ? events
          .slice(0, 40)
          .map((ev, idx) => ({
            id: String(ev?.id || `pub-ev-${idx + 1}`).trim().slice(0, 80),
            sequence: typeof ev?.sequence === 'number' ? ev.sequence : idx + 1,
            type: String(ev?.type || 'atualizacao').trim().slice(0, 40),
            authorRole: String(ev?.authorRole || 'solicitante').trim().slice(0, 40),
            authorLabel: String(ev?.authorLabel || '').trim().slice(0, 120),
            title: String(ev?.title || '').trim().slice(0, 200),
            message: String(ev?.message || '').trim().slice(0, 2500),
            requestedItems: Array.isArray(ev?.requestedItems)
              ? ev.requestedItems
                  .slice(0, 12)
                  .map((item) => String(item || '').trim().slice(0, 240))
                  .filter(Boolean)
              : undefined,
            dueDate: ev?.dueDate ? String(ev.dueDate).trim().slice(0, 32) : undefined,
            resultingStatus: ev?.resultingStatus ? String(ev.resultingStatus).trim().slice(0, 40) : undefined,
            createdAt: String(ev?.createdAt || new Date().toISOString()).trim().slice(0, 40),
          }))
          .filter((ev) => ev.title || ev.message)
      : [];

    if (!cleanSubject && !cleanDemand && !cleanResolution && cleanEvents.length === 0) {
      res.status(400).json({ error: 'Informe os dados do processo para gerar a publicação.' });
      return;
    }

    const knownList = Array.from(
      new Set(
        [
          ...(Array.isArray(knownNames) ? knownNames : []),
          ...cleanEvents
            .filter((ev) => ev.authorRole !== 'diretoria' && ev.authorRole !== 'sistema')
            .map((ev) => ev.authorLabel),
        ]
          .map((n) => String(n || '').trim())
          .filter(
            (n) => n.length >= 3 && n.toLowerCase() !== 'solicitante' && n.toLowerCase() !== 'solicitante (anônimo)',
          ),
      ),
    ).slice(0, 20);

    const eventsSummaryFallback = cleanEvents
      .map((ev) => `#${ev.sequence} (${ev.title || ev.type}): ${ev.message}`.trim())
      .join(' | ');
    const fallbackDemand = [
      cleanSubject ? `Assunto: ${cleanSubject}.` : '',
      cleanDemand,
      eventsSummaryFallback ? `Autos: ${eventsSummaryFallback}` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 2500);

    const buildDeterministicEvents = () =>
      cleanEvents.map((ev) => ({
        id: ev.id,
        sequence: ev.sequence,
        type: ev.type as ServerDemandEvent['type'],
        authorRole: ev.authorRole as ServerDemandEvent['authorRole'],
        authorLabel:
          ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
            ? ev.authorLabel || 'Diretoria CAMBLU'
            : '[REDACTED]',
        title: redactServerText(ev.title, knownList),
        message: redactServerText(ev.message, knownList),
        ...(ev.requestedItems && ev.requestedItems.length > 0
          ? { requestedItems: ev.requestedItems.map((item) => redactServerText(item, knownList)) }
          : {}),
        ...(ev.dueDate ? { dueDate: ev.dueDate } : {}),
        ...(ev.resultingStatus ? { resultingStatus: ev.resultingStatus as ServerDemandStatus } : {}),
        createdAt: ev.createdAt,
      }));

    try {
      const autosFormatted = cleanEvents
        .map(
          (ev) =>
            `- id="${ev.id}" | #${ev.sequence} [${ev.type} | ${ev.authorRole} | autor="${ev.authorRole === 'diretoria' || ev.authorRole === 'sistema' ? ev.authorLabel : '[SOLICITANTE]'}"]: titulo=${JSON.stringify(ev.title)} | mensagem=${JSON.stringify(ev.message)}${ev.requestedItems?.length ? ` | itens=${JSON.stringify(ev.requestedItems)}` : ''}`,
        )
        .join('\n');

      const prompt = [
        'Você é um assistente jurídico-administrativo e de privacidade (LGPD) do Centro Acadêmico de Medicina de Blumenau (CAMBLU — FURB).',
        'Sua tarefa é anonimizar TODO o processo para publicação no Diário Oficial do CAMBLU, cobrindo o assunto, a síntese inicial, TODOS os eventos dos autos e a resolução final, produzindo:',
        '1) `redactedSubject`: o assunto do processo com qualquer dado pessoal substituído por `[REDACTED]` (ou null se não houver assunto);',
        '2) `redactedDemandText`: uma síntese objetiva, clara e formal (em terceira pessoa) do objeto do processo e dos principais encaminhamentos registrados nos autos;',
        '3) `redactedResolutionText`: uma síntese objetiva, clara e formal da resolução/desfecho adotado pela gestão;',
        '4) `redactedEvents`: array com TODOS os eventos listados em AUTOS_DO_PROCESSO, preservando o `id` original e aplicando `[REDACTED]` em `title`, `message` e `requestedItems` sem alterar os fatos nem omitir eventos.',
        '',
        'REGRAS OBRIGATÓRIAS DE ANONIMIZAÇÃO (`[REDACTED]`):',
        '- Substitua TODAS as informações pessoais identificáveis pelo marcador literal `[REDACTED]`:',
        '  * Nomes, sobrenomes e apelidos de estudantes, pacientes, denunciantes, testemunhas ou pessoas físicas citadas',
        '  * E-mails, CPFs, RGs, matrículas, telefones/WhatsApp, @handles de redes sociais',
        '  * Detalhes específicos que identifiquem diretamente um indivíduo (ex.: data de nascimento, endereço residencial, número de apartamento/quarto)',
        '- NUNCA substitua por `[REDACTED]` nomes de instituições, órgãos, entidades ou instâncias acadêmicas/públicas (ex.: CAMBLU, FURB, DCE, Reitoria, Pró-Reitoria, Coordenação, Colegiado, Departamento, Diretoria, Ouvidoria, SECIMED, AAARIH, IFMSA, Hospital Santo Antônio, ligas acadêmicas, secretarias, conselhos, ministérios), cargos institucionais genéricos ou número de turma genérico (ex.: Turma 63), a menos que identifiquem alguém sozinho.',
        '- Mantenha os textos concisos, impessoais, fiéis aos fatos dos autos e prontos para publicação.',
        knownList.length > 0
          ? `Nomes/e-mails conhecidos de participantes para ocultar obrigatoriamente com [REDACTED]: ${knownList.join(', ')}`
          : '',
        '',
        'Responda APENAS com um JSON válido no formato {"redactedSubject": string | null, "redactedDemandText": string, "redactedResolutionText": string, "redactedEvents": [{"id": string, "title": string, "message": string, "requestedItems": string[]}]}.',
        '',
        cleanSubject ? `ASSUNTO_PROCESSO: ${JSON.stringify(cleanSubject)}` : '',
        `RELATO_INICIAL: ${JSON.stringify(cleanDemand)}`,
        autosFormatted ? `AUTOS_DO_PROCESSO:\n${autosFormatted}` : '',
        `RESOLUCAO_INFORMADA: ${JSON.stringify(cleanResolution)}`,
      ]
        .filter(Boolean)
        .join('\n');

      const { payload } = await callGeminiGenerateContent({
        model: AI_MODELS.flash,
        auth: getServerGeminiAuth(),
        body: {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            thinkingConfig: { thinkingLevel: AI_THINKING_LEVELS.flashLow },
            responseMimeType: 'application/json',
          },
        },
      });

      const rawText = (payload.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join('')
        .trim();
      const parsed = JSON.parse(stripMarkdownCodeFence(rawText)) as {
        redactedSubject?: string | null;
        redactedDemandText?: string;
        redactedResolutionText?: string;
        redactedEvents?: Array<{
          id?: string;
          title?: string;
          message?: string;
          requestedItems?: string[];
        }>;
      };

      const aiEventsById = new Map<string, { title?: string; message?: string; requestedItems?: string[] }>();
      if (Array.isArray(parsed.redactedEvents)) {
        for (const item of parsed.redactedEvents) {
          if (item?.id) aiEventsById.set(String(item.id), item);
        }
      }

      const redactedSubject = cleanSubject
        ? redactServerText(parsed.redactedSubject ?? cleanSubject, knownList)
        : null;
      const redactedDemandText = redactServerText(parsed.redactedDemandText ?? fallbackDemand, knownList);
      const redactedResolutionText = redactServerText(parsed.redactedResolutionText ?? cleanResolution, knownList);
      const redactedEvents = cleanEvents.map((ev) => {
        const aiEv = aiEventsById.get(ev.id);
        const nextItems =
          ev.requestedItems && ev.requestedItems.length > 0
            ? (Array.isArray(aiEv?.requestedItems) && aiEv.requestedItems.length > 0
                ? aiEv.requestedItems
                : ev.requestedItems
              ).map((item) => redactServerText(String(item || ''), knownList))
            : undefined;
        return {
          id: ev.id,
          sequence: ev.sequence,
          type: ev.type as ServerDemandEvent['type'],
          authorRole: ev.authorRole as ServerDemandEvent['authorRole'],
          authorLabel:
            ev.authorRole === 'diretoria' || ev.authorRole === 'sistema'
              ? ev.authorLabel || 'Diretoria CAMBLU'
              : '[REDACTED]',
          title: redactServerText(aiEv?.title ?? ev.title, knownList),
          message: redactServerText(aiEv?.message ?? ev.message, knownList),
          ...(nextItems && nextItems.length > 0 ? { requestedItems: nextItems } : {}),
          ...(ev.dueDate ? { dueDate: ev.dueDate } : {}),
          ...(ev.resultingStatus ? { resultingStatus: ev.resultingStatus as ServerDemandStatus } : {}),
          createdAt: ev.createdAt,
        };
      });

      res.json({
        ok: true,
        redactedSubject,
        redactedDemandText,
        redactedResolutionText,
        redactedEvents,
        usedAi: true,
      });
    } catch (err) {
      console.warn('[CAMBLU-API] Fallback determinístico em /api/demands/redact-ai', err);
      res.json({
        ok: true,
        redactedSubject: cleanSubject ? redactServerText(cleanSubject, knownList) : null,
        redactedDemandText: redactServerText(fallbackDemand, knownList),
        redactedResolutionText: redactServerText(cleanResolution, knownList),
        redactedEvents: buildDeterministicEvents(),
        usedAi: false,
      });
    }
  });

  return router;
}
