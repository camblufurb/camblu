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

    const cleanName = sanitizeString(body.name, 140);
    if (cleanName.length < 2) {
      res.status(400).json({ error: 'Informe seu nome completo (mínimo 2 caracteres).' });
      return;
    }

    const cleanCpf = digitsOnlyServer(body.cpf);
    if (!isValidCpfServer(cleanCpf)) {
      res.status(400).json({ error: 'Informe um CPF válido com 11 dígitos.' });
      return;
    }

    const cleanPhone = digitsOnlyServer(body.phone).slice(0, 20);
    if (cleanPhone.length < 10 || cleanPhone.length > 15) {
      res.status(400).json({ error: 'Informe um telefone/WhatsApp válido com DDD.' });
      return;
    }

    const affiliation = body.affiliation === 'externo' ? 'externo' : body.affiliation === 'FURB' ? 'FURB' : null;
    if (!affiliation) {
      res.status(400).json({ error: 'Selecione um vínculo acadêmico válido (FURB ou externo).' });
      return;
    }

    const isFurb = affiliation === 'FURB';
    const cleanTurma = isFurb ? sanitizeString(body.turma, 12).replace(/\D+/g, '') : '';
    const isCalouro = isFurb && Boolean(body.isCalouro);
    const rawTshirt = isCalouro ? sanitizeString(body.tshirtSize, 20).toUpperCase() : '';
    const cleanTshirt =
      isCalouro && rawTshirt
        ? VALID_TSHIRT_SIZES.has(rawTshirt)
          ? rawTshirt
          : sanitizeString(body.tshirtSize, 20)
        : undefined;

    const safeEnrollmentUrl = isFurb ? isSafeEnrollmentPdfUrl(body.enrollmentSummaryUrl, uid) : undefined;
    const cleanFileName = safeEnrollmentUrl
      ? sanitizeString(body.enrollmentSummaryFileName, 180) || 'resumo-matricula.pdf'
      : undefined;
    const cleanUploadedAt = safeEnrollmentUrl
      ? sanitizeString(body.enrollmentSummaryUploadedAt, 50) || undefined
      : undefined;

    const tokenEmail = (decoded.email || '').trim().toLowerCase();
    const safeEmail = isValidEmailStrict(tokenEmail) ? tokenEmail : '';
    const access = await resolveAdminAccess(db, decoded);
    const nowIso = new Date().toISOString();

    try {
      const userRef = db.collection('users').doc(uid);
      const cpfIndexCol = db.collection('cpfIndex');
      const newCpfRef = cpfIndexCol.doc(cleanCpf);

      let savedProfile: Record<string, unknown> = {};

      await db.runTransaction(async (tx) => {
        const [userSnap, newCpfSnap, legacyUsersSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(newCpfRef),
          tx.get(db.collection('users').where('cpf', '==', cleanCpf).limit(2)),
        ]);

        const existing = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : null;
        const prevCpf = digitsOnlyServer(existing?.cpf);

        const oldCpfRef = prevCpf && prevCpf !== cleanCpf ? cpfIndexCol.doc(prevCpf) : null;
        const oldCpfSnap = oldCpfRef ? await tx.get(oldCpfRef) : null;

        if (newCpfSnap.exists && newCpfSnap.data()?.uid !== uid) {
          throw new AppHttpError(409, 'Este CPF já está cadastrado em outra conta CAMBLU.');
        }
        if (legacyUsersSnap.docs.some((docSnap) => docSnap.id !== uid)) {
          throw new AppHttpError(409, 'Este CPF já está cadastrado em outra conta CAMBLU.');
        }

        const existingName = typeof existing?.name === 'string' ? existing.name.trim() : '';
        const existingAff = existing?.affiliation === 'externo' ? 'externo' : 'FURB';
        const existingEnrollUrl =
          typeof existing?.enrollmentSummaryUrl === 'string' ? existing.enrollmentSummaryUrl : '';

        const identityChanged =
          !existing ||
          cleanName !== existingName ||
          cleanCpf !== prevCpf ||
          affiliation !== existingAff ||
          (safeEnrollmentUrl || '') !== existingEnrollUrl;

        const shouldResetEnrollment = Boolean(
          identityChanged && (Boolean(existing?.enrollmentVerified) || !isFurb),
        );

        tx.set(
          newCpfRef,
          {
            uid,
            updatedAt: nowIso,
            ...(newCpfSnap.exists ? {} : { createdAt: nowIso }),
          },
          { merge: true },
        );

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
            profileCompleted: true,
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
            profileCompleted: true,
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
            profileCompleted: true,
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
              return cData.ownerUid !== uid || digitsOnlyServer(cData.ownerCpf) !== cleanCpf;
            });
            for (let i = 0; i < pendingRefs.length; i += 400) {
              const chunk = pendingRefs.slice(i, i + 400);
              const batch = db.batch();
              for (const cDoc of chunk) {
                batch.set(cDoc.ref, { ownerUid: uid, ownerCpf: cleanCpf }, { merge: true });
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

      // Vincula certificados históricos/de eventos pendentes associados por CPF ao UID deste usuário
      try {
        const cpfClaim = await claimPendingCertificatesByCpf({
          db,
          uid,
          cleanCpf,
          safeEmail,
        });
        claimedCertificatesCount = cpfClaim.claimedCount;
      } catch (backfillCpfErr) {
        console.warn('[CAMBLU-API] Falha não bloqueante no backfill de certificados por CPF', {
          uid,
          message: (backfillCpfErr as Error)?.message,
        });
      }

      res.json({ ok: true, profile: savedProfile, claimedCertificatesCount });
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
