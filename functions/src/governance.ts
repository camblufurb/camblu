import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { Auth, DecodedIdToken } from 'firebase-admin/auth';
import { Router, type Request, type Response } from 'express';
import type { GeminiAuthInput } from './geminiClient.js';
import {
  buildDeterministicBulkValidation,
  validateBulkGestaoExtractionWithAi,
  type BulkGestaoExistingMember,
  type BulkGestaoMemberDraft,
} from './gestaoBulkValidator.js';
import { digitsOnlyServer, isValidCpfServer, isValidEmailStrict } from './securityHelpers.js';

export const PRIMARY_ADMIN_EMAIL = 'camblufurb@gmail.com';

export interface BoardDirectorRecord {
  email: string;
  name: string;
  cargo?: string;
  active: boolean;
  cambluMulherAccess: boolean;
  addedAt: string;
  addedByEmail?: string;
  updatedAt: string;
  updatedByEmail?: string;
}

export interface AdminAccessResolution {
  isAdmin: boolean;
  isPrimaryAdmin: boolean;
  canAccessCambluMulher: boolean;
  email: string;
  name?: string;
}

function sanitizeDirectorText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Resolves live RBAC permissions for a verified Firebase token against the primary institutional
 * account and the `boardDirectors` Firestore collection.
 */
export async function resolveAdminAccess(
  db: Firestore,
  decoded: DecodedIdToken | null,
): Promise<AdminAccessResolution> {
  if (!decoded || !decoded.email || decoded.email_verified !== true) {
    return {
      isAdmin: false,
      isPrimaryAdmin: false,
      canAccessCambluMulher: false,
      email: '',
    };
  }

  const emailLower = decoded.email.trim().toLowerCase();
  if (emailLower === PRIMARY_ADMIN_EMAIL) {
    return {
      isAdmin: true,
      isPrimaryAdmin: true,
      canAccessCambluMulher: true,
      email: emailLower,
      name: typeof decoded.name === 'string' ? decoded.name : undefined,
    };
  }

  const snap = await db.collection('boardDirectors').doc(emailLower).get();
  if (!snap.exists) {
    return {
      isAdmin: false,
      isPrimaryAdmin: false,
      canAccessCambluMulher: false,
      email: emailLower,
    };
  }

  const data = (snap.data() || {}) as Partial<BoardDirectorRecord>;
  if (data.active !== true) {
    return {
      isAdmin: false,
      isPrimaryAdmin: false,
      canAccessCambluMulher: false,
      email: emailLower,
    };
  }

  return {
    isAdmin: true,
    isPrimaryAdmin: false,
    canAccessCambluMulher: Boolean(data.cambluMulherAccess),
    email: emailLower,
    name: typeof data.name === 'string' ? data.name : undefined,
  };
}

/**
 * Synchronizes Firebase Auth custom claims for Storage rules alignment and optionally revokes
 * refresh tokens when permissions are removed or downgraded.
 */
export async function syncDirectorAuthClaims(
  authAdmin: Auth,
  emailLower: string,
  nextAccess: { isAdmin: boolean; isPrimaryAdmin: boolean; canAccessCambluMulher: boolean },
): Promise<{ synced: boolean; changed: boolean; uid: string | null }> {
  try {
    const userRecord = await authAdmin.getUserByEmail(emailLower);
    const existingClaims = (userRecord.customClaims || {}) as Record<string, unknown>;
    const prevAdmin = existingClaims.cambluAdmin === true;
    const prevPrimary = existingClaims.cambluPrimaryAdmin === true;
    const prevMulher = existingClaims.cambluMulherAccess === true;

    const changed =
      prevAdmin !== nextAccess.isAdmin ||
      prevPrimary !== nextAccess.isPrimaryAdmin ||
      prevMulher !== nextAccess.canAccessCambluMulher;

    if (!changed) {
      return { synced: true, changed: false, uid: userRecord.uid };
    }

    const updatedClaims: Record<string, unknown> = { ...existingClaims };
    if (nextAccess.isAdmin) {
      updatedClaims.cambluAdmin = true;
      updatedClaims.cambluPrimaryAdmin = nextAccess.isPrimaryAdmin;
      updatedClaims.cambluMulherAccess = nextAccess.canAccessCambluMulher;
    } else {
      delete updatedClaims.cambluAdmin;
      delete updatedClaims.cambluPrimaryAdmin;
      delete updatedClaims.cambluMulherAccess;
    }

    await authAdmin.setCustomUserClaims(userRecord.uid, updatedClaims);
    if ((prevAdmin && !nextAccess.isAdmin) || (prevMulher && !nextAccess.canAccessCambluMulher)) {
      await authAdmin.revokeRefreshTokens(userRecord.uid).catch(() => undefined);
    }

    return { synced: true, changed: true, uid: userRecord.uid };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'auth/user-not-found') {
      return { synced: false, changed: false, uid: null };
    }
    throw err;
  }
}

/**
 * Lists verified notification recipients for CAMBLU Mulher protocol alerts.
 * Prefers explicitly authorized active directors; falls back to the primary institutional inbox if none exist yet.
 */
export async function listCambluMulherNotificationEmails(db: Firestore): Promise<string[]> {
  try {
    const snap = await db
      .collection('boardDirectors')
      .where('active', '==', true)
      .where('cambluMulherAccess', '==', true)
      .get();
    const list = snap.docs
      .map((d) => String(d.data()?.email || d.id || '').trim().toLowerCase())
      .filter((e) => isValidEmailStrict(e));
    if (list.length > 0) {
      return Array.from(new Set(list));
    }
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao consultar destinatárias CAMBLU Mulher; usando fallback institucional', {
      message: (err as Error)?.message,
    });
  }
  return [PRIMARY_ADMIN_EMAIL];
}

export function createGovernanceRouter(deps: {
  db: Firestore;
  authAdmin: Auth;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit?: (bucketKey: string, maxRequests: number, windowMs: number) => Promise<boolean>;
  getServerGeminiAuth?: () => GeminiAuthInput;
}): Router {
  const { db, authAdmin, verifyBearerToken, enforceRateLimit, getServerGeminiAuth } = deps;
  const router = Router();

  // Syncs custom claims on client login / refresh so Storage & Firestore rules reflect director status immediately
  router.post('/auth/sync-claims', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Sessão inválida.' });
      return;
    }
    try {
      const access = await resolveAdminAccess(db, decoded);
      let claimsUpdated = false;
      if (access.email) {
        const currentAdminClaim = decoded.cambluAdmin === true;
        const currentPrimaryClaim = decoded.cambluPrimaryAdmin === true;
        const currentMulherClaim = decoded.cambluMulherAccess === true;
        if (
          currentAdminClaim !== access.isAdmin ||
          currentPrimaryClaim !== access.isPrimaryAdmin ||
          currentMulherClaim !== access.canAccessCambluMulher
        ) {
          const syncRes = await syncDirectorAuthClaims(authAdmin, access.email, access);
          claimsUpdated = syncRes.changed;
        }
      }
      res.json({
        ok: true,
        isAdmin: access.isAdmin,
        isPrimaryAdmin: access.isPrimaryAdmin,
        canAccessCambluMulher: access.canAccessCambluMulher,
        claimsUpdated,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/auth/sync-claims', {
        uid: decoded.uid,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível sincronizar permissões da conta.' });
    }
  });

  // Lists configured directors (readable by any active admin in /back)
  router.get('/admin/directors', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode visualizar as permissões.' });
      return;
    }

    try {
      const snap = await db.collection('boardDirectors').get();
      const directors = snap.docs
        .map((docSnap) => {
          const d = (docSnap.data() || {}) as Partial<BoardDirectorRecord>;
          return {
            email: (d.email || docSnap.id).toLowerCase(),
            name: d.name || '',
            cargo: d.cargo || '',
            active: d.active === true,
            cambluMulherAccess: Boolean(d.cambluMulherAccess),
            addedAt: d.addedAt || '',
            addedByEmail: d.addedByEmail || '',
            updatedAt: d.updatedAt || d.addedAt || '',
            updatedByEmail: d.updatedByEmail || '',
          } satisfies BoardDirectorRecord;
        })
        .sort((a, b) => a.email.localeCompare(b.email));

      res.json({
        ok: true,
        primaryAdminEmail: PRIMARY_ADMIN_EMAIL,
        callerAccess: access,
        directors,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em GET /api/admin/directors', {
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível listar a diretoria cadastrada.' });
    }
  });

  // Adds or replaces a board director (strictly primary institutional account only to avoid privilege escalation)
  router.post('/admin/directors', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode adicionar ou alterar diretores.`,
      });
      return;
    }

    const body = (req.body || {}) as {
      email?: string;
      name?: string;
      cargo?: string;
      active?: boolean;
      cambluMulherAccess?: boolean;
    };

    const emailLower = sanitizeDirectorText(body.email, 160).toLowerCase();
    if (!isValidEmailStrict(emailLower)) {
      res.status(400).json({ error: 'Informe um endereço de e-mail Google válido.' });
      return;
    }
    if (emailLower === PRIMARY_ADMIN_EMAIL) {
      res.status(400).json({
        error: `A conta ${PRIMARY_ADMIN_EMAIL} já possui acesso integral permanente.`,
      });
      return;
    }

    const cleanName = sanitizeDirectorText(body.name, 140);
    if (cleanName.length < 2) {
      res.status(400).json({ error: 'Informe o nome completo do diretor ou diretora.' });
      return;
    }
    const cleanCargo = sanitizeDirectorText(body.cargo, 100);
    const active = body.active !== false;
    const cambluMulherAccess = Boolean(body.cambluMulherAccess);
    const nowIso = new Date().toISOString();

    try {
      const ref = db.collection('boardDirectors').doc(emailLower);
      const existingSnap = await ref.get();
      const existingData = existingSnap.exists ? (existingSnap.data() as Partial<BoardDirectorRecord>) : null;

      const record: BoardDirectorRecord = {
        email: emailLower,
        name: cleanName,
        ...(cleanCargo ? { cargo: cleanCargo } : {}),
        active,
        cambluMulherAccess,
        addedAt: existingData?.addedAt || nowIso,
        addedByEmail: existingData?.addedByEmail || access.email,
        updatedAt: nowIso,
        updatedByEmail: access.email,
      };

      await ref.set(
        {
          ...record,
          ...(cleanCargo ? {} : { cargo: FieldValue.delete() }),
        },
        { merge: true },
      );

      await syncDirectorAuthClaims(authAdmin, emailLower, {
        isAdmin: active,
        isPrimaryAdmin: false,
        canAccessCambluMulher: active && cambluMulherAccess,
      });

      res.json({ ok: true, director: record });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/admin/directors', {
        emailLower,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível salvar as permissões do diretor.' });
    }
  });

  // Updates active or CAMBLU Mulher permissions for a director
  router.patch('/admin/directors/:email', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode alterar permissões da diretoria.`,
      });
      return;
    }

    const emailLower = decodeURIComponent(String(req.params.email || '')).trim().toLowerCase();
    if (!isValidEmailStrict(emailLower) || emailLower === PRIMARY_ADMIN_EMAIL) {
      res.status(400).json({ error: 'E-mail de diretor inválido para edição.' });
      return;
    }

    const body = (req.body || {}) as {
      name?: string;
      cargo?: string;
      active?: boolean;
      cambluMulherAccess?: boolean;
    };

    try {
      const ref = db.collection('boardDirectors').doc(emailLower);
      const snap = await ref.get();
      if (!snap.exists) {
        res.status(404).json({ error: 'Diretor não encontrado.' });
        return;
      }

      const prev = (snap.data() || {}) as Partial<BoardDirectorRecord>;
      const nextName = body.name !== undefined ? sanitizeDirectorText(body.name, 140) : prev.name || emailLower;
      if (nextName.length < 2) {
        res.status(400).json({ error: 'Nome do diretor inválido.' });
        return;
      }
      const nextCargo = body.cargo !== undefined ? sanitizeDirectorText(body.cargo, 100) : prev.cargo || '';
      const nextActive = typeof body.active === 'boolean' ? body.active : prev.active === true;
      const nextMulher =
        typeof body.cambluMulherAccess === 'boolean'
          ? body.cambluMulherAccess
          : Boolean(prev.cambluMulherAccess);
      const nowIso = new Date().toISOString();

      const updated: BoardDirectorRecord = {
        email: emailLower,
        name: nextName,
        ...(nextCargo ? { cargo: nextCargo } : {}),
        active: nextActive,
        cambluMulherAccess: nextMulher,
        addedAt: prev.addedAt || nowIso,
        addedByEmail: prev.addedByEmail || access.email,
        updatedAt: nowIso,
        updatedByEmail: access.email,
      };

      await ref.set(
        {
          ...updated,
          ...(nextCargo ? {} : { cargo: FieldValue.delete() }),
        },
        { merge: true },
      );

      await syncDirectorAuthClaims(authAdmin, emailLower, {
        isAdmin: nextActive,
        isPrimaryAdmin: false,
        canAccessCambluMulher: nextActive && nextMulher,
      });

      res.json({ ok: true, director: updated });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em PATCH /api/admin/directors/:email', {
        emailLower,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível atualizar o diretor.' });
    }
  });

  // Removes a director and revokes claims immediately
  router.delete('/admin/directors/:email', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode remover diretores.`,
      });
      return;
    }

    const emailLower = decodeURIComponent(String(req.params.email || '')).trim().toLowerCase();
    if (!emailLower || emailLower === PRIMARY_ADMIN_EMAIL) {
      res.status(400).json({ error: 'Conta inválida para remoção.' });
      return;
    }

    try {
      await db.collection('boardDirectors').doc(emailLower).delete();
      await syncDirectorAuthClaims(authAdmin, emailLower, {
        isAdmin: false,
        isPrimaryAdmin: false,
        canAccessCambluMulher: false,
      });
      res.json({ ok: true, removedEmail: emailLower });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em DELETE /api/admin/directors/:email', {
        emailLower,
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível remover o diretor.' });
    }
  });

  // Automatically revokes /back and CAMBLU Mulher access for past management directors when a new term is created
  router.post('/admin/directors/revoke-previous', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode revogar acessos da gestão anterior.`,
      });
      return;
    }

    const body = (req.body || {}) as {
      newGestaoId?: string;
      keepEmails?: string[];
    };
    const keepSet = new Set(
      (Array.isArray(body.keepEmails) ? body.keepEmails : [])
        .map((e) => sanitizeDirectorText(e, 160).toLowerCase())
        .filter((e) => isValidEmailStrict(e)),
    );
    keepSet.add(PRIMARY_ADMIN_EMAIL);

    try {
      const snap = await db.collection('boardDirectors').get();
      const nowIso = new Date().toISOString();
      const revokedEmails: string[] = [];

      for (const docSnap of snap.docs) {
        const d = (docSnap.data() || {}) as Partial<BoardDirectorRecord>;
        const emailLower = (d.email || docSnap.id).trim().toLowerCase();
        if (!emailLower || keepSet.has(emailLower)) continue;
        if (d.active !== true && !d.cambluMulherAccess) continue;

        await docSnap.ref.set(
          {
            active: false,
            cambluMulherAccess: false,
            updatedAt: nowIso,
            updatedByEmail: access.email,
          },
          { merge: true },
        );

        await syncDirectorAuthClaims(authAdmin, emailLower, {
          isAdmin: false,
          isPrimaryAdmin: false,
          canAccessCambluMulher: false,
        }).catch(() => undefined);

        revokedEmails.push(emailLower);
      }

      res.json({
        ok: true,
        newGestaoId: sanitizeDirectorText(body.newGestaoId, 80),
        revokedCount: revokedEmails.length,
        revokedEmails,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/admin/directors/revoke-previous', {
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível revogar os acessos da gestão passada.' });
    }
  });

  // Validates bulk-pasted management members ("Nome Completo, CPF, email") using gemini-3.5-flash-lite
  router.post('/admin/gestoes/validate-bulk-extract', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autenticada pode validar cadastros em massa.' });
      return;
    }

    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`gestaoBulkValidate_${decoded?.uid || 'admin'}`, 35, 10 * 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Limite temporário de validações atingido. Aguarde alguns instantes.' });
        return;
      }
    }

    const body = (req.body || {}) as {
      rawText?: string;
      draftEntries?: BulkGestaoMemberDraft[];
      existingMembers?: BulkGestaoExistingMember[];
    };

    const rawText = String(body.rawText || '').trim().slice(0, 24000);
    const draftEntries: BulkGestaoMemberDraft[] = Array.isArray(body.draftEntries)
      ? body.draftEntries.slice(0, 120).map((item) => ({
          name: sanitizeDirectorText(item?.name, 140),
          cpf: digitsOnlyServer(item?.cpf),
          email: sanitizeDirectorText(item?.email, 160).toLowerCase(),
        }))
      : [];
    const existingMembers: BulkGestaoExistingMember[] = Array.isArray(body.existingMembers)
      ? body.existingMembers.slice(0, 120).map((m) => ({
          id: sanitizeDirectorText(m?.id, 80),
          name: sanitizeDirectorText(m?.name, 140),
          cargo: sanitizeDirectorText(m?.cargo, 100),
          email: sanitizeDirectorText(m?.email, 160).toLowerCase(),
          cpf: digitsOnlyServer(m?.cpf),
        }))
      : [];

    if (!rawText && draftEntries.length === 0) {
      res.status(400).json({ error: 'Cole as respostas dos membros antes de validar.' });
      return;
    }

    if (!getServerGeminiAuth) {
      res.json({
        ok: true,
        entries: buildDeterministicBulkValidation(draftEntries, existingMembers),
        usedAi: false,
      });
      return;
    }

    try {
      const result = await validateBulkGestaoExtractionWithAi({
        rawText,
        draftEntries,
        existingMembers,
        auth: getServerGeminiAuth(),
      });
      res.json({ ok: true, entries: result.entries, usedAi: result.usedAi });
    } catch (err) {
      console.warn('[CAMBLU-API] Fallback determinístico em POST /api/admin/gestoes/validate-bulk-extract', {
        message: (err as Error)?.message,
      });
      res.json({
        ok: true,
        entries: buildDeterministicBulkValidation(draftEntries, existingMembers),
        usedAi: false,
      });
    }
  });

  // One-click / CLI-triggered CPF index synchronization across existing users
  router.post('/admin/backfill-cpf-index', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta principal (${PRIMARY_ADMIN_EMAIL}) pode sincronizar o índice de CPFs.`,
      });
      return;
    }

    try {
      const usersSnap = await db.collection('users').get();
      const byCpf = new Map<string, string[]>();
      for (const userDoc of usersSnap.docs) {
        const cleanCpf = digitsOnlyServer(userDoc.data()?.cpf);
        if (!cleanCpf || !isValidCpfServer(cleanCpf)) continue;
        const owners = byCpf.get(cleanCpf) || [];
        owners.push(userDoc.id);
        byCpf.set(cleanCpf, owners);
      }

      const conflicts = Array.from(byCpf.entries())
        .filter(([, uids]) => uids.length > 1)
        .map(([cpf, uids]) => ({ cpfMasked: `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**`, count: uids.length }));

      if (conflicts.length > 0) {
        res.status(409).json({
          error: 'Foram encontrados CPFs duplicados na base atual; resolva antes de consolidar o índice.',
          conflicts,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const entries = Array.from(byCpf.entries());
      for (let i = 0; i < entries.length; i += 400) {
        const batch = db.batch();
        for (const [cpf, uids] of entries.slice(i, i + 400)) {
          batch.set(
            db.collection('cpfIndex').doc(cpf),
            { uid: uids[0], updatedAt: nowIso },
            { merge: true },
          );
        }
        await batch.commit();
      }

      res.json({ ok: true, indexedCount: entries.length });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em POST /api/admin/backfill-cpf-index', {
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Falha ao sincronizar índice de CPFs.' });
    }
  });

  return router;
}
