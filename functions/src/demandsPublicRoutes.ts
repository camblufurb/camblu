import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  countAttachmentsInEvents,
  formatProtocolNumber,
  generateAccessKeyServer,
  hashAccessKeyServer,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_EVENT,
  MAX_TOTAL_ATTACHMENTS_PER_DEMAND,
  normalizeProtocolNumber,
  normalizeStoredDemand,
  sanitizeAttachmentFileName,
  sanitizeDemandForClient,
  VALID_DEMAND_TOPICS,
  verifyFileMagicBytes,
  type ServerDemandAttachment,
  type ServerDemandDoc,
  type ServerDemandEvent,
  type ServerDemandTopic,
} from './demands.js';
import { createDemandAccessHelpers } from './demandsHelpers.js';
import type { SendTransactionalEmailParams } from './emailService.js';
import { listCambluMulherNotificationEmails, PRIMARY_ADMIN_EMAIL } from './governance.js';
import {
  createAuthMutationRateLimiter,
  createStrictPinAndLookupLimiter,
  getClientIp,
  type EnforceRateLimitFn,
} from './rateLimiters.js';
import {
  AppHttpError,
  installAsyncErrorWrapper,
  isValidEmailStrict,
  isValidFirestoreDocId,
  resolveSafeHttpError,
  sanitizeHeaderString,
} from './securityHelpers.js';

export function createDemandsPublicRouter(deps: {
  db: Firestore;
  storageAdmin: Storage;
  storageBucket: string;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
  getMulherSigningKeyHex: () => Promise<string>;
  resolveSiteOrigin: (req: Request) => string;
  sendDemandEmail: (params: SendTransactionalEmailParams) => Promise<boolean>;
  sendEmailBestEffort: (params: SendTransactionalEmailParams, timeoutMs?: number) => Promise<boolean>;
}): Router {
  const {
    db,
    storageAdmin,
    storageBucket,
    verifyBearerToken,
    enforceRateLimit,
    getMulherSigningKeyHex,
    resolveSiteOrigin,
    sendDemandEmail,
    sendEmailBestEffort,
  } = deps;

  const router = installAsyncErrorWrapper(Router());
  const authMutationLimiter = createAuthMutationRateLimiter();
  const strictLookupLimiter = createStrictPinAndLookupLimiter();
  const { findDemandById, resolveDemandCaller, ensureMulherUnlockedForAdmin } = createDemandAccessHelpers({
    db,
    verifyBearerToken,
    getMulherSigningKeyHex,
  });

  // Autuação (abertura) de demanda regular ou relato sigiloso CAMBLU Mulher
  router.post('/demands/send', authMutationLimiter, async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const sendAllowed = await enforceRateLimit(`demandSend_${clientIp}`, 8, 10 * 60 * 1000);
    if (!sendAllowed) {
      res.status(429).json({
        error: 'Muitas solicitações enviadas em sequência. Aguarde alguns minutos e tente novamente.',
      });
      return;
    }

    const { topic, subject, trackingMode, anonymous, userAllowsPublic, senderName, senderEmail, turma, message } =
      (req.body || {}) as {
        topic?: string;
        subject?: string;
        trackingMode?: 'account' | 'anonymous';
        anonymous?: boolean;
        userAllowsPublic?: boolean;
        senderName?: string;
        senderEmail?: string;
        turma?: string;
        message?: string;
      };

    if (
      !topic ||
      !VALID_DEMAND_TOPICS.includes(topic as ServerDemandTopic) ||
      !message ||
      message.trim().length < 5
    ) {
      res.status(400).json({ error: 'Tópico ou descrição da demanda inválidos (mínimo de 5 caracteres).' });
      return;
    }

    const typedTopic = topic as ServerDemandTopic;
    const isConfidential = typedTopic === 'CAMBLU Mulher';
    const requestedAnonymous = Boolean(anonymous) || trackingMode === 'anonymous';
    const resolvedMode: 'account' | 'anonymous' = requestedAnonymous ? 'anonymous' : 'account';

    let ownerUid: string | null = null;
    let cleanSenderName: string | null = null;
    let cleanSenderEmail: string | null = null;

    if (resolvedMode === 'account') {
      const decoded = await verifyBearerToken(req);
      if (!decoded) {
        res.status(401).json({
          error: 'Faça login com sua Conta Google para acompanhar pela conta ou selecione o envio anônimo.',
        });
        return;
      }
      ownerUid = decoded.uid;
      cleanSenderName = sanitizeHeaderString(senderName || decoded.name || 'Acadêmico(a) CAMBLU', 140) || null;
      const rawEmailCandidate = sanitizeHeaderString(decoded.email || senderEmail || '', 160).toLowerCase();
      cleanSenderEmail = isValidEmailStrict(rawEmailCandidate) ? rawEmailCandidate : null;
    }

    const cleanSubject = sanitizeHeaderString(subject, 140) || null;
    const cleanTurma = sanitizeHeaderString(turma, 16).replace(/\D+/g, '') || null;
    const cleanMessage = message.trim().slice(0, 4000);
    const nowIso = new Date().toISOString();
    const year = new Date().getFullYear();
    const id = `dem-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const initialEventId = `evt-${randomUUID().slice(0, 10)}`;

    try {
      const counterRef = db.collection('systemCounters').doc(`demands_${year}`);
      const demandRef = db.collection(isConfidential ? 'confidentialDemands' : 'demands').doc(id);

      let generatedAccessKey: string | null = null;
      let createdDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const counterSnap = await tx.get(counterRef);
        const nextSeq = ((counterSnap.data()?.seq as number | undefined) || 0) + 1;
        const protocolNumber = formatProtocolNumber(year, nextSeq);

        let accessKeyHash: string | null = null;
        if (resolvedMode === 'anonymous') {
          generatedAccessKey = generateAccessKeyServer();
          accessKeyHash = hashAccessKeyServer(protocolNumber, generatedAccessKey);
        } else {
          generatedAccessKey = null;
        }

        const initialEvent: ServerDemandEvent = {
          id: initialEventId,
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel:
            resolvedMode === 'anonymous'
              ? 'Solicitante (Anônimo)'
              : cleanSenderName || cleanSenderEmail || 'Solicitante',
          title: isConfidential ? 'Autuação Sigilosa — CAMBLU Mulher' : 'Autuação da Demanda',
          message: cleanMessage,
          resultingStatus: 'recebida',
          createdAt: nowIso,
        };

        createdDemand = {
          id,
          protocolNumber,
          accessKeyHash,
          accessKey: generatedAccessKey,
          topic: typedTopic,
          subject: cleanSubject,
          status: 'recebida',
          trackingMode: resolvedMode,
          ownerUid,
          senderName: cleanSenderName,
          senderEmail: cleanSenderEmail,
          turma: cleanTurma,
          anonymous: resolvedMode === 'anonymous',
          confidential: isConfidential,
          userAllowsPublic: isConfidential ? false : Boolean(userAllowsPublic),
          isPublic: false,
          publicDemandText: null,
          publicResolutionText: null,
          publishedAt: null,
          message: cleanMessage,
          events: [initialEvent],
          pendingRequestCount: 0,
          revisionCount: 0,
          evaluation: null,
          dispatchedEmail: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          closedAt: null,
        };

        tx.set(counterRef, { seq: nextSeq, year, updatedAt: nowIso }, { merge: true });
        tx.set(demandRef, createdDemand);
      });

      const siteOrigin = resolveSiteOrigin(req);
      const mulherRecipients = isConfidential ? await listCambluMulherNotificationEmails(db) : [];
      const emailPayload = isConfidential
        ? {
            to: mulherRecipients,
            subject: `[CAMBLU Mulher — Sigiloso] Novo protocolo ${createdDemand.protocolNumber}`,
            text: [
              'Novo relato sigiloso autuado no canal CAMBLU Mulher.',
              `Protocolo: ${createdDemand.protocolNumber}`,
              '',
              'Por proteção ao sigilo das partes, o conteúdo completo, assunto e identificação não são enviados por e-mail e ficam acessíveis apenas às diretoras autorizadas no painel /back mediante PIN do CAMBLU Mulher.',
              '',
              `Acessar painel restrito: ${siteOrigin}/back/demandas`,
            ].join('\n'),
          }
        : {
            to: PRIMARY_ADMIN_EMAIL,
            replyTo: cleanSenderEmail && isValidEmailStrict(cleanSenderEmail) ? cleanSenderEmail : undefined,
            subject: `[${typedTopic}] Protocolo ${createdDemand.protocolNumber}${cleanSubject ? ` — ${cleanSubject}` : ''}`,
            text: [
              'Novo processo autuado na Ouvidoria CAMBLU',
              `Protocolo: ${createdDemand.protocolNumber}`,
              `Tópico: ${typedTopic}`,
              cleanSubject ? `Assunto: ${cleanSubject}` : null,
              `Modalidade: ${createdDemand.anonymous ? 'Anônimo (acompanhamento por protocolo e chave)' : 'Identificado (Conta Google)'}`,
              cleanSenderName ? `Nome: ${cleanSenderName}` : null,
              cleanSenderEmail ? `E-mail: ${cleanSenderEmail}` : null,
              cleanTurma ? `Turma: ${cleanTurma}` : null,
              '',
              cleanMessage,
              '',
              `Gerenciar no painel: ${siteOrigin}/back/demandas`,
            ]
              .filter((line) => line !== null)
              .join('\n'),
          };

      const dispatchedEmail = await sendDemandEmail(emailPayload);

      if (dispatchedEmail) {
        createdDemand.dispatchedEmail = true;
        await demandRef.update({ dispatchedEmail: true }).catch(() => undefined);
      }

      res.json({
        ok: true,
        id: createdDemand.id,
        protocolNumber: createdDemand.protocolNumber,
        accessKey: generatedAccessKey,
        eventId: initialEventId,
        dispatchedEmail,
        demand: sanitizeDemandForClient(createdDemand),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao autuar demanda no Firestore', {
        origin: 'functions -> /api/demands/send',
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível protocolar a demanda.' });
    }
  });

  // Lista processos vinculados à Conta Google do usuário autenticado
  router.get('/demands/mine', authMutationLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Faça login para consultar seus processos.' });
      return;
    }

    const allowed = await enforceRateLimit(`demandMine_${decoded.uid}`, 60, 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas consultas seguidas. Aguarde um instante.' });
      return;
    }

    try {
      const [regularOwnerSnap, regularPartSnap, confOwnerSnap, confPartSnap] = await Promise.all([
        db.collection('demands').where('ownerUid', '==', decoded.uid).get(),
        db.collection('demands').where('participantUids', 'array-contains', decoded.uid).get(),
        db.collection('confidentialDemands').where('ownerUid', '==', decoded.uid).get(),
        db.collection('confidentialDemands').where('participantUids', 'array-contains', decoded.uid).get(),
      ]);
      const byId = new Map<string, ReturnType<typeof sanitizeDemandForClient>>();
      for (const docSnap of [
        ...regularOwnerSnap.docs,
        ...regularPartSnap.docs,
        ...confOwnerSnap.docs,
        ...confPartSnap.docs,
      ]) {
        const normalized = normalizeStoredDemand(docSnap.id, docSnap.data());
        if (normalized.mergedIntoId) continue;
        byId.set(docSnap.id, sanitizeDemandForClient(normalized, 'requester'));
      }
      const list = Array.from(byId.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      res.json({ ok: true, demands: list });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em GET /api/demands/mine', {
        origin: 'functions -> /api/demands/mine',
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível carregar seus processos.' });
    }
  });

  // Consulta de processo por número de protocolo (+ chave de acesso para anônimo ou Bearer Token para titular/admin)
  router.post('/demands/lookup', strictLookupLimiter, async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const lookupAllowed = await enforceRateLimit(`demandLookup_${clientIp}`, 30, 10 * 60 * 1000, {
      failClosed: true,
    });
    if (!lookupAllowed) {
      res.status(429).json({
        error: 'Muitas consultas realizadas em sequência. Aguarde alguns minutos e tente novamente.',
      });
      return;
    }

    const { protocolNumber, accessKey } = (req.body || {}) as {
      protocolNumber?: string;
      accessKey?: string;
    };

    const normalizedProto = normalizeProtocolNumber(protocolNumber);
    if (!normalizedProto || normalizedProto.length < 6) {
      res.status(400).json({ error: 'Informe um número de protocolo válido (ex.: CAMBLU-2026-0001).' });
      return;
    }

    try {
      let snap = await db
        .collection('demands')
        .where('protocolNumber', '==', normalizedProto)
        .limit(1)
        .get();

      if (snap.empty) {
        snap = await db
          .collection('confidentialDemands')
          .where('protocolNumber', '==', normalizedProto)
          .limit(1)
          .get();
      }

      if (snap.empty) {
        res.status(404).json({ error: 'Protocolo não encontrado ou credenciais inválidas.' });
        return;
      }

      const docSnap = snap.docs[0];
      let demand = normalizeStoredDemand(docSnap.id, docSnap.data());

      if (demand.mergedIntoId && isValidFirestoreDocId(demand.mergedIntoId)) {
        const redirected = await findDemandById(demand.mergedIntoId);
        if (redirected) {
          demand = normalizeStoredDemand(redirected.snap.id, redirected.snap.data()!);
        }
      }

      const role = await resolveDemandCaller(req, demand, { protocolNumber: normalizedProto, accessKey });

      if (!role) {
        res.status(404).json({ error: 'Protocolo não encontrado ou credenciais inválidas.' });
        return;
      }

      const unlockCheck = await ensureMulherUnlockedForAdmin(req, role, demand);
      if (!unlockCheck.ok) {
        res.status(403).json({ error: unlockCheck.error });
        return;
      }

      res.json({
        ok: true,
        demand: sanitizeDemandForClient(demand, role === 'admin' ? 'admin' : 'requester'),
        callerRole: role,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/lookup', {
        origin: 'functions -> /api/demands/lookup',
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Falha ao consultar o protocolo.' });
    }
  });

  // Upload de anexo privado vinculado a uma movimentação do processo
  router.post('/demands/:id/attachments', authMutationLimiter, async (req: Request, res: Response) => {
    const attachAllowed = await enforceRateLimit(`demandAttach_${getClientIp(req)}`, 30, 10 * 60 * 1000);
    if (!attachAllowed) {
      res.status(429).json({ error: 'Muitos envios de anexos em sequência. Aguarde alguns minutos.' });
      return;
    }

    const demandId = String(req.params.id || '').trim();
    const { eventId, fileName, contentType, dataBase64, protocolNumber, accessKey } = (req.body || {}) as {
      eventId?: string;
      fileName?: string;
      contentType?: string;
      dataBase64?: string;
      protocolNumber?: string;
      accessKey?: string;
    };

    if (!isValidFirestoreDocId(demandId) || !eventId || !fileName || !contentType || !dataBase64) {
      res.status(400).json({ error: 'Dados do anexo incompletos ou identificador inválido.' });
      return;
    }

    const normalizedMime = String(contentType).trim().toLowerCase();
    if (!ALLOWED_ATTACHMENT_MIME_TYPES.includes(normalizedMime as (typeof ALLOWED_ATTACHMENT_MIME_TYPES)[number])) {
      res.status(400).json({ error: 'Formato não permitido. Envie apenas PDF, JPG, PNG ou WEBP.' });
      return;
    }

    const rawBase64 = String(dataBase64).includes(',') ? String(dataBase64).split(',').pop() || '' : String(dataBase64);
    const buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_ATTACHMENT_BYTES) {
      res.status(400).json({ error: 'Arquivo vazio ou acima do limite máximo de 10 MB.' });
      return;
    }

    if (!verifyFileMagicBytes(buffer, normalizedMime)) {
      res.status(400).json({ error: 'O conteúdo do arquivo não corresponde ao formato declarado.' });
      return;
    }

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap } = found;

      const demand = normalizeStoredDemand(snap.id, snap.data()!);
      const role = await resolveDemandCaller(req, demand, { protocolNumber, accessKey });
      if (!role) {
        res.status(403).json({ error: 'Sem permissão para anexar arquivos a este processo.' });
        return;
      }
      const unlockCheck = await ensureMulherUnlockedForAdmin(req, role, demand);
      if (!unlockCheck.ok) {
        res.status(403).json({ error: unlockCheck.error });
        return;
      }

      const expectedAuthorRole = role === 'admin' ? 'diretoria' : 'solicitante';
      const targetEvent = demand.events.find((ev) => ev.id === eventId);
      if (!targetEvent || targetEvent.authorRole !== expectedAuthorRole) {
        res.status(400).json({ error: 'Movimentação inválida para anexar documento.' });
        return;
      }

      if ((targetEvent.attachments?.length || 0) >= MAX_ATTACHMENTS_PER_EVENT) {
        res.status(400).json({ error: `Limite de ${MAX_ATTACHMENTS_PER_EVENT} anexos por movimentação atingido.` });
        return;
      }

      if (countAttachmentsInEvents(demand.events) >= MAX_TOTAL_ATTACHMENTS_PER_DEMAND) {
        res.status(400).json({
          error: `Limite máximo de ${MAX_TOTAL_ATTACHMENTS_PER_DEMAND} anexos por processo atingido.`,
        });
        return;
      }

      const attachmentId = `att-${randomUUID().slice(0, 10)}`;
      const safeName = sanitizeAttachmentFileName(fileName);
      const storagePath = `demand-attachments/${demandId}/${attachmentId}-${safeName}`;
      const uploadedAt = new Date().toISOString();

      const bucket = storageAdmin.bucket(storageBucket);
      await bucket.file(storagePath).save(buffer, {
        resumable: false,
        contentType: normalizedMime,
        metadata: {
          cacheControl: 'private, no-store',
          metadata: {
            demandId,
            eventId,
            uploadedBy: expectedAuthorRole,
          },
        },
      });

      const newAttachment: ServerDemandAttachment = {
        id: attachmentId,
        fileName: safeName,
        contentType: normalizedMime,
        sizeBytes: buffer.length,
        storagePath,
        uploadedAt,
        uploadedBy: expectedAuthorRole,
      };

      let updatedDemand!: ServerDemandDoc;
      try {
        await db.runTransaction(async (tx) => {
          const freshSnap = await tx.get(demandRef);
          if (!freshSnap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
          const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
          if (countAttachmentsInEvents(fresh.events) >= MAX_TOTAL_ATTACHMENTS_PER_DEMAND) {
            throw new AppHttpError(
              400,
              `Limite máximo de ${MAX_TOTAL_ATTACHMENTS_PER_DEMAND} anexos por processo atingido.`,
            );
          }
          const nextEvents = fresh.events.map((ev) => {
            if (ev.id !== eventId) return ev;
            const current = ev.attachments || [];
            if (current.length >= MAX_ATTACHMENTS_PER_EVENT) {
              throw new AppHttpError(400, `Limite de ${MAX_ATTACHMENTS_PER_EVENT} anexos por movimentação atingido.`);
            }
            return { ...ev, attachments: [...current, newAttachment] };
          });
          updatedDemand = { ...fresh, events: nextEvents, updatedAt: uploadedAt };
          tx.update(demandRef, { events: nextEvents, updatedAt: uploadedAt });
        });
      } catch (txErr) {
        await bucket.file(storagePath).delete().catch(() => undefined);
        throw txErr;
      }

      res.json({
        ok: true,
        attachment: newAttachment,
        demand: sanitizeDemandForClient(updatedDemand, role === 'admin' ? 'admin' : 'requester'),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/attachments', {
        origin: 'functions -> /api/demands/:id/attachments',
        demandId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Falha ao salvar anexo.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Download autenticado/verificado de anexo privado do processo
  router.post(
    '/demands/:id/attachments/:attachmentId/download',
    strictLookupLimiter,
    async (req: Request, res: Response) => {
      const allowed = await enforceRateLimit(`demandDownload_${getClientIp(req)}`, 45, 10 * 60 * 1000, {
        failClosed: true,
      });
      if (!allowed) {
        res.status(429).json({ error: 'Muitos downloads em sequência. Aguarde alguns minutos.' });
        return;
      }
      const demandId = String(req.params.id || '').trim();
      const attachmentId = String(req.params.attachmentId || '').trim();
      const { protocolNumber, accessKey } = (req.body || {}) as {
        protocolNumber?: string;
        accessKey?: string;
      };

      if (!isValidFirestoreDocId(demandId) || !attachmentId || attachmentId.length > 128) {
        res.status(400).json({ error: 'Identificadores inválidos.' });
        return;
      }

      try {
        const foundDemand = await findDemandById(demandId);
        if (!foundDemand) {
          res.status(404).json({ error: 'Processo não encontrado.' });
          return;
        }
        const { snap } = foundDemand;
        const demand = normalizeStoredDemand(snap.id, snap.data()!);
        const role = await resolveDemandCaller(req, demand, { protocolNumber, accessKey });
        if (!role) {
          res.status(403).json({ error: 'Sem permissão para baixar este documento.' });
          return;
        }
        const unlockCheck = await ensureMulherUnlockedForAdmin(req, role, demand);
        if (!unlockCheck.ok) {
          res.status(403).json({ error: unlockCheck.error });
          return;
        }

        let found: ServerDemandAttachment | undefined;
        for (const ev of demand.events) {
          const match = ev.attachments?.find((a) => a.id === attachmentId);
          if (match) {
            found = match;
            break;
          }
        }

        const allowedAttachmentPrefixes = [
          `demand-attachments/${demandId}/`,
          ...(demand.mergedSourceIds || []).map((sid) => `demand-attachments/${sid}/`),
        ];
        if (
          !found ||
          !found.storagePath ||
          found.storagePath.includes('..') ||
          !allowedAttachmentPrefixes.some((prefix) => found.storagePath.startsWith(prefix))
        ) {
          res.status(404).json({ error: 'Anexo não encontrado neste processo.' });
          return;
        }

        const bucket = storageAdmin.bucket(storageBucket);
        const [bytes] = await bucket.file(found.storagePath).download();
        res.setHeader('Content-Type', found.contentType || 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `inline; filename="${sanitizeAttachmentFileName(found.fileName).replace(/"/g, '')}"`,
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(bytes);
      } catch (err) {
        console.error('[CAMBLU-API] Erro em download de anexo de demanda', {
          origin: 'functions -> /api/demands/:id/attachments/:attachmentId/download',
          demandId,
          attachmentId,
          message: (err as Error)?.message,
        });
        res.status(500).json({ error: 'Não foi possível baixar o anexo.' });
      }
    },
  );

  // Manifestação ou resposta do solicitante
  router.post('/demands/:id/respond', authMutationLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`demandRespond_${getClientIp(req)}`, 25, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas respostas enviadas em sequência. Aguarde alguns minutos.' });
      return;
    }
    const demandId = String(req.params.id || '').trim();
    if (!isValidFirestoreDocId(demandId)) {
      res.status(400).json({ error: 'Identificador de processo inválido.' });
      return;
    }
    const { message, inReplyToEventId, entryKind, eventTitle, protocolNumber, accessKey } = (req.body || {}) as {
      message?: string;
      inReplyToEventId?: string;
      entryKind?: 'informacao' | 'solicitacao';
      eventTitle?: string;
      protocolNumber?: string;
      accessKey?: string;
    };
    const isNewRequest = entryKind === 'solicitacao';
    const cleanEventTitle = sanitizeHeaderString(eventTitle || '', 120);

    const cleanMessage = String(message || '').trim().slice(0, 4000);
    if (cleanMessage.length < 2) {
      res.status(400).json({ error: 'Escreva sua resposta ou observação sobre o documento antes de enviar.' });
      return;
    }

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap } = found;

      const demand = normalizeStoredDemand(snap.id, snap.data()!);
      const role = await resolveDemandCaller(req, demand, { protocolNumber, accessKey });
      if (!role || role === 'admin') {
        res.status(403).json({ error: 'Apenas o solicitante deste protocolo pode enviar manifestações.' });
        return;
      }

      if (demand.status === 'finalizada') {
        res.status(400).json({
          error: 'Este protocolo está finalizado. Para continuar interagindo, solicite revisão para reabri-lo.',
        });
        return;
      }

      const respondingUser = role === 'owner' ? await verifyBearerToken(req) : null;
      const nowIso = new Date().toISOString();
      const newEventId = `evt-${randomUUID().slice(0, 10)}`;
      let updatedDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(demandRef);
        if (!freshSnap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
        if (fresh.status === 'finalizada') {
          throw new AppHttpError(400, 'Este protocolo já foi finalizado.');
        }

        const openSolicitations = fresh.events.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled);
        const targetReplyId =
          !isNewRequest && inReplyToEventId && openSolicitations.some((ev) => ev.id === inReplyToEventId)
            ? inReplyToEventId
            : !isNewRequest && openSolicitations.length === 1
              ? openSolicitations[0].id
              : undefined;

        const updatedEvents = fresh.events.map((ev) => {
          if (!isNewRequest && ev.type === 'solicitacao' && !ev.requestFulfilled) {
            if (targetReplyId ? ev.id === targetReplyId : openSolicitations.length > 0 && !inReplyToEventId) {
              return { ...ev, requestFulfilled: true };
            }
          }
          return ev;
        });

        const nextSequence = (updatedEvents[updatedEvents.length - 1]?.sequence || updatedEvents.length) + 1;
        const responderName = respondingUser
          ? sanitizeHeaderString(respondingUser.name || respondingUser.email || '', 120)
          : '';
        const authorLabel =
          role === 'owner' && responderName
            ? responderName
            : fresh.anonymous && !respondingUser
              ? 'Solicitante (Anônimo)'
              : fresh.senderName || fresh.senderEmail || 'Solicitante';
        const replyEvent: ServerDemandEvent = {
          id: newEventId,
          sequence: nextSequence,
          type: 'resposta_usuario',
          authorRole: 'solicitante',
          authorLabel,
          title:
            cleanEventTitle ||
            (isNewRequest
              ? 'Nova Solicitação / Pedido ao CAMBLU'
              : targetReplyId
                ? 'Resposta à Solicitação da Diretoria'
                : 'Informação / Manifestação do Solicitante'),
          message: cleanMessage,
          inReplyToEventId: targetReplyId,
          resultingStatus: 'respondida_usuario',
          createdAt: nowIso,
        };

        const finalEvents = [...updatedEvents, replyEvent];
        const remainingOpen = finalEvents.filter((ev) => ev.type === 'solicitacao' && !ev.requestFulfilled).length;

        updatedDemand = {
          ...fresh,
          events: finalEvents,
          status: 'respondida_usuario',
          pendingRequestCount: remainingOpen,
          updatedAt: nowIso,
        };

        tx.update(demandRef, {
          events: finalEvents,
          status: 'respondida_usuario',
          pendingRequestCount: remainingOpen,
          updatedAt: nowIso,
        });
      });

      const siteOrigin = resolveSiteOrigin(req);
      const recipients = updatedDemand.confidential
        ? await listCambluMulherNotificationEmails(db)
        : PRIMARY_ADMIN_EMAIL;
      await sendEmailBestEffort(
        updatedDemand.confidential
          ? {
              to: recipients,
              subject: `[CAMBLU Mulher — Sigiloso] Atualização no protocolo ${updatedDemand.protocolNumber}`,
              text: [
                `Nova manifestação registrada no processo sigiloso ${updatedDemand.protocolNumber}.`,
                '',
                'Por proteção ao sigilo das partes, o conteúdo completo não é enviado por e-mail e fica acessível apenas às diretoras autorizadas no painel /back mediante PIN do CAMBLU Mulher.',
                '',
                `Abrir painel restrito: ${siteOrigin}/back/demandas`,
              ].join('\n'),
            }
          : {
              to: recipients,
              replyTo: updatedDemand.anonymous ? undefined : updatedDemand.senderEmail || undefined,
              subject: `[Protocolo ${updatedDemand.protocolNumber}] Nova manifestação do solicitante (${updatedDemand.topic})`,
              text: [
                `O solicitante enviou uma nova resposta no processo ${updatedDemand.protocolNumber}.`,
                `Tópico: ${updatedDemand.topic}`,
                updatedDemand.subject ? `Assunto: ${updatedDemand.subject}` : null,
                '',
                cleanMessage,
                '',
                `Abrir processo no painel: ${siteOrigin}/back/demandas`,
              ]
                .filter((line) => line !== null)
                .join('\n'),
            },
      );

      res.json({
        ok: true,
        eventId: newEventId,
        demand: sanitizeDemandForClient(updatedDemand, 'requester'),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/respond', {
        origin: 'functions -> /api/demands/:id/respond',
        demandId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível registrar sua resposta.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Avaliação de satisfação do atendimento após finalização do protocolo
  router.post('/demands/:id/evaluate', authMutationLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`demandEvaluate_${getClientIp(req)}`, 20, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas tentativas em sequência. Aguarde alguns minutos.' });
      return;
    }
    const demandId = String(req.params.id || '').trim();
    if (!isValidFirestoreDocId(demandId)) {
      res.status(400).json({ error: 'Identificador de processo inválido.' });
      return;
    }
    const { rating, comment, protocolNumber, accessKey } = (req.body || {}) as {
      rating?: number;
      comment?: string;
      protocolNumber?: string;
      accessKey?: string;
    };

    const numRating = Math.round(Number(rating));
    if (!Number.isFinite(numRating) || numRating < 1 || numRating > 5) {
      res.status(400).json({ error: 'Escolha uma nota de 1 a 5 estrelas para avaliar o atendimento.' });
      return;
    }

    const cleanComment = String(comment || '').trim().slice(0, 1500);

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap } = found;

      const demand = normalizeStoredDemand(snap.id, snap.data()!);
      const role = await resolveDemandCaller(req, demand, { protocolNumber, accessKey });
      if (!role || role === 'admin') {
        res.status(403).json({ error: 'Apenas o solicitante pode avaliar este protocolo.' });
        return;
      }

      if (demand.status !== 'finalizada') {
        res.status(400).json({ error: 'A avaliação só pode ser enviada quando o protocolo estiver finalizado.' });
        return;
      }

      if (demand.evaluation) {
        res.status(400).json({ error: 'Este protocolo já recebeu sua avaliação.' });
        return;
      }

      const nowIso = new Date().toISOString();
      let updatedDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(demandRef);
        if (!freshSnap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
        if (fresh.status !== 'finalizada') throw new AppHttpError(400, 'Protocolo não está finalizado.');
        if (fresh.evaluation) throw new AppHttpError(400, 'Protocolo já avaliado.');

        const evaluation = {
          rating: numRating,
          ...(cleanComment ? { comment: cleanComment } : {}),
          submittedAt: nowIso,
        };

        const nextSequence = (fresh.events[fresh.events.length - 1]?.sequence || fresh.events.length) + 1;
        const evalEvent: ServerDemandEvent = {
          id: `evt-${randomUUID().slice(0, 10)}`,
          sequence: nextSequence,
          type: 'avaliacao',
          authorRole: 'solicitante',
          authorLabel:
            fresh.anonymous ? 'Solicitante (Anônimo)' : fresh.senderName || fresh.senderEmail || 'Solicitante',
          title: `Avaliação Registrada (${numRating}/5)`,
          message: cleanComment || `Atendimento avaliado com nota ${numRating} de 5.`,
          resultingStatus: 'finalizada',
          createdAt: nowIso,
        };

        const nextEvents = [...fresh.events, evalEvent];
        updatedDemand = {
          ...fresh,
          evaluation,
          events: nextEvents,
          updatedAt: nowIso,
        };

        tx.update(demandRef, {
          evaluation,
          events: nextEvents,
          updatedAt: nowIso,
        });
      });

      res.json({ ok: true, demand: sanitizeDemandForClient(updatedDemand, 'requester') });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/evaluate', {
        origin: 'functions -> /api/demands/:id/evaluate',
        demandId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível salvar sua avaliação.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Solicitação de revisão e reabertura de protocolo finalizado com justificativa
  router.post('/demands/:id/reopen', authMutationLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`demandReopen_${getClientIp(req)}`, 15, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas solicitações de revisão em sequência. Aguarde alguns minutos.' });
      return;
    }
    const demandId = String(req.params.id || '').trim();
    if (!isValidFirestoreDocId(demandId)) {
      res.status(400).json({ error: 'Identificador de processo inválido.' });
      return;
    }
    const { comment, protocolNumber, accessKey } = (req.body || {}) as {
      comment?: string;
      protocolNumber?: string;
      accessKey?: string;
    };

    const cleanComment = String(comment || '').trim().slice(0, 2500);
    if (cleanComment.length < 10) {
      res.status(400).json({
        error: 'Descreva o motivo do pedido de revisão com pelo menos 10 caracteres.',
      });
      return;
    }

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap } = found;

      const demand = normalizeStoredDemand(snap.id, snap.data()!);
      const role = await resolveDemandCaller(req, demand, { protocolNumber, accessKey });
      if (!role || role === 'admin') {
        res.status(403).json({ error: 'Apenas o solicitante pode solicitar revisão deste protocolo.' });
        return;
      }

      if (demand.status !== 'finalizada') {
        res.status(400).json({ error: 'Apenas protocolos finalizados podem ser reabertos para revisão.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const newEventId = `evt-${randomUUID().slice(0, 10)}`;
      let updatedDemand!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(demandRef);
        if (!freshSnap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
        if (fresh.status !== 'finalizada') throw new AppHttpError(400, 'Protocolo não está finalizado.');

        const nextSequence = (fresh.events[fresh.events.length - 1]?.sequence || fresh.events.length) + 1;
        const nextRevisionCount = (fresh.revisionCount || 0) + 1;

        const revisionEvent: ServerDemandEvent = {
          id: newEventId,
          sequence: nextSequence,
          type: 'revisao',
          authorRole: 'solicitante',
          authorLabel:
            fresh.anonymous ? 'Solicitante (Anônimo)' : fresh.senderName || fresh.senderEmail || 'Solicitante',
          title: `Pedido de Revisão #${nextRevisionCount} (Reabertura)`,
          message: cleanComment,
          resultingStatus: 'em_revisao',
          createdAt: nowIso,
        };

        const nextEvents = [...fresh.events, revisionEvent];
        updatedDemand = {
          ...fresh,
          status: 'em_revisao',
          revisionCount: nextRevisionCount,
          closedAt: null,
          evaluation: null,
          events: nextEvents,
          updatedAt: nowIso,
        };

        tx.update(demandRef, {
          status: 'em_revisao',
          revisionCount: nextRevisionCount,
          closedAt: null,
          evaluation: null,
          events: nextEvents,
          updatedAt: nowIso,
        });
      });

      const siteOrigin = resolveSiteOrigin(req);
      const recipients = updatedDemand.confidential
        ? await listCambluMulherNotificationEmails(db)
        : PRIMARY_ADMIN_EMAIL;
      await sendEmailBestEffort(
        updatedDemand.confidential
          ? {
              to: recipients,
              subject: `[CAMBLU Mulher — Sigiloso] Pedido de revisão ${updatedDemand.protocolNumber}`,
              text: [
                `O protocolo sigiloso ${updatedDemand.protocolNumber} foi reaberto mediante pedido de revisão.`,
                '',
                'Por proteção ao sigilo das partes, os detalhes ficam acessíveis apenas às diretoras autorizadas no painel /back mediante PIN do CAMBLU Mulher.',
                '',
                `Revisar no painel: ${siteOrigin}/back/demandas`,
              ].join('\n'),
            }
          : {
              to: recipients,
              replyTo: updatedDemand.anonymous ? undefined : updatedDemand.senderEmail || undefined,
              subject: `[REVISÃO ${updatedDemand.protocolNumber}] Demanda reaberta pelo solicitante`,
              text: [
                `O protocolo ${updatedDemand.protocolNumber} foi reaberto mediante pedido de revisão.`,
                `Tópico: ${updatedDemand.topic}`,
                updatedDemand.subject ? `Assunto: ${updatedDemand.subject}` : null,
                '',
                'Comentário do solicitante:',
                cleanComment,
                '',
                `Revisar no painel: ${siteOrigin}/back/demandas`,
              ]
                .filter((line) => line !== null)
                .join('\n'),
            },
      );

      res.json({
        ok: true,
        eventId: newEventId,
        demand: sanitizeDemandForClient(updatedDemand, 'requester'),
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/reopen', {
        origin: 'functions -> /api/demands/:id/reopen',
        demandId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível reabrir a demanda.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Autorização ou revogação, pelo solicitante, do consentimento de publicação anônima no Diário Oficial
  router.post('/demands/:id/public-consent', authMutationLimiter, async (req: Request, res: Response) => {
    const allowed = await enforceRateLimit(`demandConsent_${getClientIp(req)}`, 20, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas alterações de consentimento em sequência. Aguarde alguns minutos.' });
      return;
    }
    const demandId = String(req.params.id || '').trim();
    if (!isValidFirestoreDocId(demandId)) {
      res.status(400).json({ error: 'Identificador de processo inválido.' });
      return;
    }
    const { userAllowsPublic, protocolNumber, accessKey } = (req.body || {}) as {
      userAllowsPublic?: boolean;
      protocolNumber?: string;
      accessKey?: string;
    };

    try {
      const found = await findDemandById(demandId);
      if (!found) {
        res.status(404).json({ error: 'Processo não encontrado.' });
        return;
      }
      const { ref: demandRef, snap } = found;

      const demand = normalizeStoredDemand(snap.id, snap.data()!);
      const role = await resolveDemandCaller(req, demand, { protocolNumber, accessKey });
      if (!role || role === 'admin') {
        res.status(403).json({ error: 'Apenas o solicitante pode alterar esta preferência.' });
        return;
      }

      const nextConsent = Boolean(userAllowsPublic);
      if (demand.confidential && nextConsent) {
        res.status(400).json({ error: 'Relatos sigilosos do CAMBLU Mulher não podem ser publicados no Diário Oficial.' });
        return;
      }

      const nowIso = new Date().toISOString();
      let updated!: ServerDemandDoc;

      await db.runTransaction(async (tx) => {
        const freshSnap = await tx.get(demandRef);
        if (!freshSnap.exists) throw new AppHttpError(404, 'Processo não encontrado.');
        const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
        const nextIsPublic = nextConsent ? Boolean(fresh.isPublic) : false;
        const nextPublishedAt = nextIsPublic ? fresh.publishedAt || null : null;

        tx.update(demandRef, {
          userAllowsPublic: nextConsent,
          isPublic: nextIsPublic,
          publishedAt: nextPublishedAt,
          updatedAt: nowIso,
        });

        if (!nextConsent) {
          tx.delete(db.collection('publicDiary').doc(demandId));
        }

        updated = {
          ...fresh,
          userAllowsPublic: nextConsent,
          isPublic: nextIsPublic,
          publishedAt: nextPublishedAt,
          updatedAt: nowIso,
        };
      });

      res.json({ ok: true, demand: sanitizeDemandForClient(updated, 'requester') });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/demands/:id/public-consent', {
        origin: 'functions -> /api/demands/:id/public-consent',
        demandId,
        message: (err as Error)?.message,
      });
      const safeErr = resolveSafeHttpError(err, 'Não foi possível atualizar a preferência de visibilidade.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  return router;
}
