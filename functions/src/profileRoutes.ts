import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { Router, type Request, type Response } from 'express';
import { claimPendingCertificatesByCpf } from './certificatesRoutes.js';
import { resolveAdminAccess } from './governance.js';
import {
  AppHttpError,
  digitsOnlyServer,
  installAsyncErrorWrapper,
  isValidCpfServer,
  isValidEmailStrict,
} from './securityHelpers.js';
import { createAuthMutationRateLimiter } from './rateLimiters.js';

const VALID_TSHIRT_SIZES = new Set(['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG']);

function sanitizeString(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function createProfileRouter(deps: {
  db: Firestore;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: (bucketKey: string, maxRequests: number, windowMs: number) => Promise<boolean>;
  isSafeEnrollmentPdfUrl: (url: unknown, uid: string) => string | undefined;
}): Router {
  const { db, verifyBearerToken, enforceRateLimit, isSafeEnrollmentPdfUrl } = deps;
  const router = installAsyncErrorWrapper(Router());
  router.use('/profile', createAuthMutationRateLimiter());

  router.post('/profile/save', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Faça login com Google para atualizar seu cadastro.' });
      return;
    }

    const uid = decoded.uid;
    const allowed = await enforceRateLimit(`profileSave_${uid}`, 20, 15 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas alterações seguidas. Aguarde alguns minutos e tente novamente.' });
      return;
    }

    const body = (req.body || {}) as {
      name?: string;
      cpf?: string;
      phone?: string;
      affiliation?: string;
      turma?: string;
      isCalouro?: boolean;
      tshirtSize?: string;
      enrollmentSummaryUrl?: string | null;
      enrollmentSummaryFileName?: string | null;
      enrollmentSummaryUploadedAt?: string | null;
    };

    const rawNameProvided = typeof body.name === 'string';
    const inputName = rawNameProvided ? sanitizeString(body.name, 140) : '';
    if (rawNameProvided && inputName.length > 0 && inputName.length < 2) {
      res.status(400).json({ error: 'Informe seu nome completo (mínimo 2 caracteres).' });
      return;
    }

    const rawCpfProvided = typeof body.cpf === 'string';
    const inputCpf = rawCpfProvided ? digitsOnlyServer(body.cpf) : '';
    if (rawCpfProvided && inputCpf.length > 0 && !isValidCpfServer(inputCpf)) {
      res.status(400).json({ error: 'Informe um CPF válido com 11 dígitos ou deixe em branco por enquanto.' });
      return;
    }

    const rawPhoneProvided = typeof body.phone === 'string';
    const inputPhone = rawPhoneProvided ? digitsOnlyServer(body.phone).slice(0, 20) : '';
    if (rawPhoneProvided && inputPhone.length > 0 && (inputPhone.length < 10 || inputPhone.length > 15)) {
      res.status(400).json({ error: 'Informe um telefone/WhatsApp válido com DDD ou deixe em branco por enquanto.' });
      return;
    }

    if (body.affiliation !== undefined && body.affiliation !== 'FURB' && body.affiliation !== 'externo') {
      res.status(400).json({ error: 'Selecione um vínculo acadêmico válido (FURB ou externo).' });
      return;
    }

    const rawTurmaProvided = typeof body.turma === 'string';
    const inputTurma = rawTurmaProvided ? sanitizeString(body.turma, 12).replace(/\D+/g, '') : '';

    const tokenEmail = (decoded.email || '').trim().toLowerCase();
    const safeEmail = isValidEmailStrict(tokenEmail) ? tokenEmail : '';
    const tokenName = sanitizeString(decoded.name, 140);
    const access = await resolveAdminAccess(db, decoded);
    const nowIso = new Date().toISOString();

    try {
      const userRef = db.collection('users').doc(uid);
      const cpfIndexCol = db.collection('cpfIndex');

      let savedProfile: Record<string, unknown> = {};
      let resolvedCleanCpf = '';
      let resolvedProfileCompleted = false;
      let missingFields: string[] = [];

      await db.runTransaction(async (tx) => {
        const userSnap = await tx.get(userRef);
        const existing = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : null;
        const prevCpf = digitsOnlyServer(existing?.cpf);

        const cleanName = rawNameProvided
          ? inputName || sanitizeString(existing?.name, 140) || tokenName || 'Acadêmico(a) CAMBLU'
          : sanitizeString(existing?.name, 140) || tokenName || 'Acadêmico(a) CAMBLU';
        const cleanCpf = rawCpfProvided ? inputCpf : prevCpf;
        const cleanPhone = rawPhoneProvided
          ? inputPhone
          : digitsOnlyServer(existing?.phone).slice(0, 20);
        const affiliation: 'FURB' | 'externo' =
          body.affiliation === 'externo'
            ? 'externo'
            : body.affiliation === 'FURB'
              ? 'FURB'
              : existing?.affiliation === 'externo'
                ? 'externo'
                : 'FURB';
        const isFurb = affiliation === 'FURB';
        const cleanTurma = isFurb
          ? rawTurmaProvided
            ? inputTurma
            : sanitizeString(existing?.turma, 12).replace(/\D+/g, '')
          : '';
        const isCalouro = isFurb && (body.isCalouro !== undefined ? Boolean(body.isCalouro) : Boolean(existing?.isCalouro));
        const rawTshirt = isCalouro
          ? body.tshirtSize !== undefined
            ? sanitizeString(body.tshirtSize, 20).toUpperCase()
            : sanitizeString(existing?.tshirtSize, 20).toUpperCase()
          : '';
        const cleanTshirt =
          isCalouro && rawTshirt
            ? VALID_TSHIRT_SIZES.has(rawTshirt)
              ? rawTshirt
              : sanitizeString(body.tshirtSize ?? existing?.tshirtSize, 20)
            : undefined;

        const enrollUrlProvided = body.enrollmentSummaryUrl !== undefined;
        const safeEnrollmentUrl = isFurb
          ? enrollUrlProvided
            ? isSafeEnrollmentPdfUrl(body.enrollmentSummaryUrl, uid)
            : isSafeEnrollmentPdfUrl(existing?.enrollmentSummaryUrl, uid)
          : undefined;
        const cleanFileName = safeEnrollmentUrl
          ? sanitizeString(
              body.enrollmentSummaryFileName !== undefined
                ? body.enrollmentSummaryFileName
                : existing?.enrollmentSummaryFileName,
              180,
            ) || 'resumo-matricula.pdf'
          : undefined;
        const cleanUploadedAt = safeEnrollmentUrl
          ? sanitizeString(
              body.enrollmentSummaryUploadedAt !== undefined
                ? body.enrollmentSummaryUploadedAt
                : existing?.enrollmentSummaryUploadedAt,
              50,
            ) || undefined
          : undefined;

        const hasValidCpf = isValidCpfServer(cleanCpf);
        const hasValidPhone = cleanPhone.length >= 10 && cleanPhone.length <= 15;
        const hasValidName = cleanName.length >= 2;
        const hasRequiredTurma = !isFurb || cleanTurma.length > 0;

        missingFields = [];
        if (!hasValidName) missingFields.push('nome');
        if (!hasValidCpf) missingFields.push('CPF');
        if (!hasValidPhone) missingFields.push('WhatsApp');
        if (!hasRequiredTurma) missingFields.push('turma');
        resolvedProfileCompleted = missingFields.length === 0;
        resolvedCleanCpf = hasValidCpf ? cleanCpf : '';

        const newCpfRef = hasValidCpf ? cpfIndexCol.doc(cleanCpf) : null;
        const oldCpfRef = prevCpf && prevCpf !== cleanCpf ? cpfIndexCol.doc(prevCpf) : null;

        const [newCpfSnap, legacyUsersSnap, oldCpfSnap] = await Promise.all([
          newCpfRef ? tx.get(newCpfRef) : Promise.resolve(null),
          hasValidCpf
            ? tx.get(db.collection('users').where('cpf', '==', cleanCpf).limit(2))
            : Promise.resolve(null),
          oldCpfRef ? tx.get(oldCpfRef) : Promise.resolve(null),
        ]);

        if (newCpfSnap?.exists && newCpfSnap.data()?.uid !== uid) {
          throw new AppHttpError(409, 'Este CPF já está cadastrado em outra conta CAMBLU.');
        }
        if (legacyUsersSnap && legacyUsersSnap.docs.some((docSnap) => docSnap.id !== uid)) {
          throw new AppHttpError(409, 'Este CPF já está cadastrado em outra conta CAMBLU.');
        }

        const existingName = typeof existing?.name === 'string' ? existing.name.trim() : '';
        const existingAff = existing?.affiliation === 'externo' ? 'externo' : 'FURB';
        const existingEnrollUrl =
          typeof existing?.enrollmentSummaryUrl === 'string' ? existing.enrollmentSummaryUrl : '';

        // Preserva a verificação de matrícula quando o usuário apenas adiciona o CPF pela primeira vez
        // (ou salva telefone/turma), mas reseta se trocar/remover um CPF já salvo, nome, vínculo ou PDF.
        const cpfSwappedOrRemoved = Boolean(prevCpf && cleanCpf !== prevCpf);
        const identityChanged =
          !existing ||
          cleanName !== existingName ||
          cpfSwappedOrRemoved ||
          affiliation !== existingAff ||
          (safeEnrollmentUrl || '') !== existingEnrollUrl;

        const shouldResetEnrollment = Boolean(
          identityChanged && (Boolean(existing?.enrollmentVerified) || !isFurb),
        );

        if (newCpfRef) {
          tx.set(
            newCpfRef,
            {
              uid,
              updatedAt: nowIso,
              ...(newCpfSnap?.exists ? {} : { createdAt: nowIso }),
            },
            { merge: true },
          );
        }

        if (oldCpfRef && oldCpfSnap?.exists && oldCpfSnap.data()?.uid === uid) {
          tx.delete(oldCpfRef);
        }

        const tokenPhoto =
          typeof decoded.picture === 'string' && decoded.picture.startsWith('https://')
            ? decoded.picture
            : undefined;
        const existingPhoto =
          typeof existing?.photoURL === 'string' && existing.photoURL.startsWith('https://')
            ? existing.photoURL
            : undefined;
        const resolvedPhoto = existingPhoto || tokenPhoto;

        if (existing) {
          const updateDocPayload: Record<string, unknown> = {
            name: cleanName,
            cpf: cleanCpf,
            phone: cleanPhone,
            affiliation,
            turma: isFurb ? cleanTurma || '' : FieldValue.delete(),
            isCalouro,
            tshirtSize: cleanTshirt ?? FieldValue.delete(),
            enrollmentSummaryUrl: safeEnrollmentUrl ?? FieldValue.delete(),
            enrollmentSummaryFileName: cleanFileName ?? FieldValue.delete(),
            enrollmentSummaryUploadedAt: cleanUploadedAt ?? FieldValue.delete(),
            ...(resolvedPhoto ? { photoURL: resolvedPhoto } : {}),
            ...(shouldResetEnrollment
              ? {
                  enrollmentVerified: false,
                  enrollmentVerifiedAt: FieldValue.delete(),
                  enrollmentVerifiedUntil: FieldValue.delete(),
                  enrollmentVerificationSemester: FieldValue.delete(),
                  enrollmentVerificationReason: FieldValue.delete(),
                }
              : {}),
            profileCompleted: resolvedProfileCompleted,
            updatedAt: nowIso,
          };

          tx.update(userRef, updateDocPayload);

          savedProfile = {
            ...existing,
            uid,
            name: cleanName,
            email: (existing.email as string) || safeEmail,
            cpf: cleanCpf,
            phone: cleanPhone,
            affiliation,
            turma: isFurb ? cleanTurma : undefined,
            isCalouro,
            tshirtSize: cleanTshirt,
            enrollmentSummaryUrl: safeEnrollmentUrl,
            enrollmentSummaryFileName: cleanFileName,
            enrollmentSummaryUploadedAt: cleanUploadedAt,
            ...(resolvedPhoto ? { photoURL: resolvedPhoto } : {}),
            ...(shouldResetEnrollment
              ? {
                  enrollmentVerified: false,
                  enrollmentVerifiedAt: undefined,
                  enrollmentVerifiedUntil: null,
                  enrollmentVerificationSemester: undefined,
                  enrollmentVerificationReason: undefined,
                }
              : {}),
            role: access.isAdmin ? 'admin' : (existing.role as string) || 'student',
            profileCompleted: resolvedProfileCompleted,
            updatedAt: nowIso,
          };
        } else {
          const createPayload: Record<string, unknown> = {
            uid,
            name: cleanName,
            email: safeEmail,
            ...(resolvedPhoto ? { photoURL: resolvedPhoto } : {}),
            cpf: cleanCpf,
            phone: cleanPhone,
            affiliation,
            ...(isFurb ? { turma: cleanTurma } : {}),
            isCalouro,
            ...(cleanTshirt ? { tshirtSize: cleanTshirt } : {}),
            ...(safeEnrollmentUrl ? { enrollmentSummaryUrl: safeEnrollmentUrl } : {}),
            ...(cleanFileName ? { enrollmentSummaryFileName: cleanFileName } : {}),
            ...(cleanUploadedAt ? { enrollmentSummaryUploadedAt: cleanUploadedAt } : {}),
            enrollmentVerified: false,
            enrollmentVerifiedUntil: null,
            membershipTier: 'none',
            membershipActive: false,
            membershipValidUntil: null,
            role: access.isAdmin ? 'admin' : 'student',
            profileCompleted: resolvedProfileCompleted,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          tx.set(userRef, createPayload);
          savedProfile = createPayload;
        }
      });

      let claimedCertificatesCount = 0;

      // Vincula certificados pendentes associados por e-mail (ex.: certificados de fim de gestão) ao UID e CPF deste usuário
      if (safeEmail) {
        try {
          const certSnap = await db
            .collection('certificates')
            .where('ownerEmail', '==', safeEmail)
            .get();
          if (!certSnap.empty) {
            const pendingRefs = certSnap.docs.filter((cDoc) => {
              const cData = cDoc.data() || {};
              const needsUid = cData.ownerUid !== uid;
              const needsCpf =
                Boolean(resolvedCleanCpf) && digitsOnlyServer(cData.ownerCpf) !== resolvedCleanCpf;
              return needsUid || needsCpf;
            });
            for (let i = 0; i < pendingRefs.length; i += 400) {
              const chunk = pendingRefs.slice(i, i + 400);
              const batch = db.batch();
              for (const cDoc of chunk) {
                const patch: Record<string, unknown> = { ownerUid: uid };
                if (resolvedCleanCpf) patch.ownerCpf = resolvedCleanCpf;
                batch.set(cDoc.ref, patch, { merge: true });
              }
              await batch.commit();
            }
          }
        } catch (backfillErr) {
          console.warn('[CAMBLU-API] Falha não bloqueante no backfill de certificados por e-mail', {
            uid,
            message: (backfillErr as Error)?.message,
          });
        }
      }

      // Vincula certificados históricos/de eventos pendentes associados por CPF ao UID deste usuário (mesmo em cadastro parcial)
      if (resolvedCleanCpf) {
        try {
          const cpfClaim = await claimPendingCertificatesByCpf({
            db,
            uid,
            cleanCpf: resolvedCleanCpf,
            safeEmail,
          });
          claimedCertificatesCount = cpfClaim.claimedCount;
        } catch (backfillCpfErr) {
          console.warn('[CAMBLU-API] Falha não bloqueante no backfill de certificados por CPF', {
            uid,
            message: (backfillCpfErr as Error)?.message,
          });
        }
      }

      res.json({
        ok: true,
        profile: savedProfile,
        claimedCertificatesCount,
        missingFields,
      });
    } catch (err) {
      if (err instanceof AppHttpError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('[CAMBLU-API] Erro em POST /api/profile/save', {
        origin: 'functions -> /api/profile/save',
        uid,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível salvar seu cadastro acadêmico.' });
    }
  });

  return router;
}
