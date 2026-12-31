import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import { resolveAdminAccess } from './governance.js';
import {
  createAuthMutationRateLimiter,
  type EnforceRateLimitFn,
} from './rateLimiters.js';
import {
  digitsOnlyServer,
  installAsyncErrorWrapper,
  isValidCpfServer,
  isValidFirestoreDocId,
} from './securityHelpers.js';

const IMPORTED_CERT_PATH_REGEX =
  /^imported-certificates\/[a-zA-Z0-9_-]{1,80}\/[a-zA-Z0-9._-]{1,140}\.(pdf|webp|png)$/i;

/**
 * Valida estritamente caminhos privados de certificados importados no Storage,
 * bloqueando path traversal, barras iniciais/invertidas e extensões não permitidas.
 */
export function isSafeImportedCertificateStoragePath(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\') || trimmed.includes('\0')) {
    return null;
  }
  return IMPORTED_CERT_PATH_REGEX.test(trimmed) ? trimmed : null;
}

/**
 * Vincula certificados pendentes associados apenas por CPF (`pending-cpf:<cpf>` ou sem `ownerUid`)
 * ao `uid` do usuário recém-cadastrado ou atualizado, sem jamais sobrescrever certificados
 * já reivindicados por outra conta ou certificados de gestão vinculados por e-mail.
 */
export async function claimPendingCertificatesByCpf(params: {
  db: Firestore;
  uid: string;
  cleanCpf: string;
  safeEmail?: string;
}): Promise<{ claimedCount: number }> {
  const { db, uid, cleanCpf, safeEmail } = params;
  if (!uid || !isValidCpfServer(cleanCpf)) {
    return { claimedCount: 0 };
  }

  const normalizedEmail = (safeEmail || '').trim().toLowerCase();
  const certSnap = await db.collection('certificates').where('ownerCpf', '==', cleanCpf).get();
  if (certSnap.empty) {
    return { claimedCount: 0 };
  }

  const claimableDocs = certSnap.docs.filter((docSnap) => {
    const cData = docSnap.data() || {};
    if (cData.certificateKind === 'gestao') return false;
    const certEmail = typeof cData.ownerEmail === 'string' ? cData.ownerEmail.trim().toLowerCase() : '';
    if (certEmail && certEmail !== normalizedEmail) return false;
    const currentUid = typeof cData.ownerUid === 'string' ? cData.ownerUid.trim() : '';
    return !currentUid || currentUid.startsWith('pending-cpf:');
  });

  if (claimableDocs.length === 0) {
    return { claimedCount: 0 };
  }

  const nowIso = new Date().toISOString();
  for (let i = 0; i < claimableDocs.length; i += 400) {
    const chunk = claimableDocs.slice(i, i + 400);
    const batch = db.batch();
    for (const docSnap of chunk) {
      batch.set(
        docSnap.ref,
        { ownerUid: uid, claimedAt: nowIso },
        { merge: true },
      );
    }
    await batch.commit();
  }

  return { claimedCount: claimableDocs.length };
}

function buildSafeDownloadFileName(rawCode: unknown, fallbackId: string, ext: string): string {
  const safeBase = String(rawCode || fallbackId || 'certificado')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80);
  return `certificado-${safeBase || 'camblu'}.${ext}`;
}

export function createCertificatesRouter(deps: {
  db: Firestore;
  storageAdmin: Storage;
  storageBucket: string;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
}): Router {
  const { db, storageAdmin, storageBucket, verifyBearerToken, enforceRateLimit } = deps;
  const router = installAsyncErrorWrapper(Router());
  router.use('/certificates', createAuthMutationRateLimiter());

  async function authorizeCertificateAccess(
    decoded: DecodedIdToken,
    certData: Record<string, unknown>,
  ): Promise<boolean> {
    const access = await resolveAdminAccess(db, decoded);
    if (access.isAdmin) return true;

    const uid = decoded.uid;
    const ownerUid = typeof certData.ownerUid === 'string' ? certData.ownerUid.trim() : '';
    if (ownerUid && ownerUid === uid) return true;

    const tokenEmail =
      decoded.email_verified === true && typeof decoded.email === 'string'
        ? decoded.email.trim().toLowerCase()
        : '';
    const certEmail =
      typeof certData.ownerEmail === 'string' ? certData.ownerEmail.trim().toLowerCase() : '';
    if (tokenEmail && certEmail && tokenEmail === certEmail) return true;

    const certCpf = digitsOnlyServer(certData.ownerCpf);
    if (
      certData.certificateKind !== 'gestao' &&
      certCpf.length === 11 &&
      (!ownerUid || ownerUid.startsWith('pending-cpf:')) &&
      (!certEmail || certEmail === tokenEmail)
    ) {
      const userSnap = await db.collection('users').doc(uid).get();
      if (userSnap.exists) {
        const userCpf = digitsOnlyServer(userSnap.data()?.cpf);
        if (userCpf === certCpf) return true;
      }
    }

    return false;
  }

  async function streamPrivateCertificateAsset(
    req: Request,
    res: Response,
    kind: 'pdf' | 'preview',
  ): Promise<void> {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Faça login com Google para acessar este certificado.' });
      return;
    }

    const certId = typeof req.params.certId === 'string' ? req.params.certId.trim() : '';
    if (!isValidFirestoreDocId(certId, 140)) {
      res.status(400).json({ error: 'Identificador de certificado inválido.' });
      return;
    }

    const allowed = await enforceRateLimit(`certAsset_${decoded.uid}`, 120, 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas requisições de certificado em sequência. Aguarde um instante.' });
      return;
    }

    try {
      const certSnap = await db.collection('certificates').doc(certId).get();
      if (!certSnap.exists) {
        res.status(404).json({ error: 'Certificado não encontrado.' });
        return;
      }

      const certData = (certSnap.data() || {}) as Record<string, unknown>;
      const authorized = await authorizeCertificateAccess(decoded, certData);
      if (!authorized) {
        res.status(403).json({ error: 'Você não tem permissão para acessar este certificado.' });
        return;
      }

      const rawPath = kind === 'pdf' ? certData.pdfStoragePath : certData.previewStoragePath;
      const safePath = isSafeImportedCertificateStoragePath(rawPath);
      if (!safePath) {
        res.status(404).json({ error: 'Arquivo do certificado não disponível.' });
        return;
      }

      if (kind === 'pdf' && !safePath.toLowerCase().endsWith('.pdf')) {
        res.status(404).json({ error: 'PDF do certificado não disponível.' });
        return;
      }
      if (kind === 'preview' && !/\.(webp|png)$/i.test(safePath)) {
        res.status(404).json({ error: 'Prévia do certificado não disponível.' });
        return;
      }

      const file = storageAdmin.bucket(storageBucket).file(safePath);
      const [exists] = await file.exists();
      if (!exists) {
        res.status(404).json({ error: 'Arquivo do certificado não encontrado no armazenamento.' });
        return;
      }

      const [bytes] = await file.download();
      const lower = safePath.toLowerCase();
      const contentType =
        kind === 'pdf'
          ? 'application/pdf'
          : lower.endsWith('.png')
            ? 'image/png'
            : 'image/webp';
      const ext = kind === 'pdf' ? 'pdf' : lower.endsWith('.png') ? 'png' : 'webp';
      const fileName = buildSafeDownloadFileName(certData.code, certId, ext);

      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(bytes);
    } catch (err) {
      console.error('[CAMBLU-API] Erro ao servir arquivo de certificado', {
        origin: `functions -> /api/certificates/:certId/${kind}`,
        certId,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível carregar o arquivo do certificado.' });
    }
  }

  // Reivindica certificados pendentes vinculados ao CPF reservado no perfil autenticado
  router.post('/certificates/claim-by-cpf', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Faça login com Google para sincronizar seus certificados.' });
      return;
    }

    const uid = decoded.uid;
    const allowed = await enforceRateLimit(`certClaim_${uid}`, 20, 15 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Muitas sincronizações seguidas. Aguarde alguns minutos.' });
      return;
    }

    try {
      const userSnap = await db.collection('users').doc(uid).get();
      if (!userSnap.exists) {
        res.json({ ok: true, claimedCount: 0 });
        return;
      }

      const userData = userSnap.data() || {};
      const cleanCpf = digitsOnlyServer(userData.cpf);
      if (!isValidCpfServer(cleanCpf)) {
        res.json({ ok: true, claimedCount: 0 });
        return;
      }

      const safeEmail =
        decoded.email_verified === true && typeof decoded.email === 'string'
          ? decoded.email.trim().toLowerCase()
          : '';
      const { claimedCount } = await claimPendingCertificatesByCpf({
        db,
        uid,
        cleanCpf,
        safeEmail,
      });

      res.json({ ok: true, claimedCount });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/certificates/claim-by-cpf', {
        origin: 'functions -> /api/certificates/claim-by-cpf',
        uid,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível sincronizar certificados pelo CPF.' });
    }
  });

  router.get('/certificates/:certId/pdf', async (req: Request, res: Response) => {
    await streamPrivateCertificateAsset(req, res, 'pdf');
  });

  router.get('/certificates/:certId/preview', async (req: Request, res: Response) => {
    await streamPrivateCertificateAsset(req, res, 'preview');
  });

  return router;
}
