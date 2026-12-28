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
import {
  digitsOnlyServer,
  installAsyncErrorWrapper,
  isValidCpfServer,
  isValidEmailStrict,
} from './securityHelpers.js';
import { createAdminRouteRateLimiter } from './rateLimiters.js';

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
 * Resolve em tempo real as permissões RBAC de um token Firebase verificado comparando
 * com a conta institucional principal e a coleção `boardDirectors` no Firestore.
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
 * Sincroniza os custom claims no Firebase Auth para alinhamento com as regras do Storage
 * e revoga os refresh tokens quando permissões administrativas ou do CAMBLU Mulher são removidas.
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
 * Lista as destinatárias verificadas para notificações do canal CAMBLU Mulher.
 * Prioriza diretoras ativas com permissão explícita; usa o e-mail institucional principal como fallback.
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
  const router = installAsyncErrorWrapper(Router());
  const adminLimiter = createAdminRouteRateLimiter();
  router.use('/auth', adminLimiter);
  router.use('/admin', adminLimiter);

  // Sincroniza custom claims no login/refresh para refletir o status de diretoria nas regras de Storage e Firestore
  router.post('/auth/sync-claims', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Sessão inválida.' });
      return;
    }

    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`syncClaims_${decoded.uid}`, 30, 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Limite temporário de sincronização atingido. Aguarde alguns instantes.' });
        return;
      }
    }

    try {
      let access = await resolveAdminAccess(db, decoded);

      // Provisiona acesso padrão ao /back para integrantes da última gestão cadastrada sem registro prévio em boardDirectors
      if (!access.isAdmin && access.email && decoded.email_verified === true) {
        const dirRef = db.collection('boardDirectors').doc(access.email);
        const dirSnap = await dirRef.get();
        if (!dirSnap.exists) {
          const gestoesSnap = await db.collection('gestoes').get();
          if (!gestoesSnap.empty) {
            const sortedTerms = gestoesSnap.docs
              .map((d) => {
                const gd = d.data() || {};
                const tsMatch = d.id.match(/^gestao-\d{4}-([a-z0-9]+)$/i);
                const parsedCreated = typeof gd.createdAt === 'string' ? Date.parse(gd.createdAt) : NaN;
                const ts = Number.isFinite(parsedCreated)
                  ? parsedCreated
                  : tsMatch?.[1]
                    ? Number.parseInt(tsMatch[1], 36) || 0
                    : 0;
                return {
                  id: d.id,
                  year: Number(gd.year || 0),
                  ts,
                  members: Array.isArray(gd.members)
                    ? (gd.members as Array<{ id?: string; name?: string; cargo?: string }>)
                    : [],
                };
              })
              .sort((a, b) => (b.year !== a.year ? b.year - a.year : b.ts !== a.ts ? b.ts - a.ts : b.id.localeCompare(a.id)));

            const latest = sortedTerms[0];
            if (latest) {
              const privSnap = await db.collection('gestaoPrivateMeta').doc(latest.id).get();
              const membersMeta = (privSnap.exists ? privSnap.data()?.membersMeta : null) as
                | Record<string, { email?: string }>
                | null;
              if (membersMeta && typeof membersMeta === 'object') {
                const matchedMember = latest.members.find((m) => {
                  const memberEmail = m?.id ? membersMeta[m.id]?.email : undefined;
                  return typeof memberEmail === 'string' && memberEmail.trim().toLowerCase() === access.email;
                });
                if (matchedMember) {
                  const nowIso = new Date().toISOString();
                  const defaultName = sanitizeDirectorText(
                    matchedMember.name || (typeof decoded.name === 'string' ? decoded.name : access.email),
                    140,
                  );
                  const defaultCargo = sanitizeDirectorText(matchedMember.cargo || '', 100);
                  const newRecord: BoardDirectorRecord = {
                    email: access.email,
                    name: defaultName || access.email,
                    ...(defaultCargo ? { cargo: defaultCargo } : {}),
                    active: true,
                    cambluMulherAccess: false,
                    addedAt: nowIso,
                    addedByEmail: 'auto-gestao-latest',
                    updatedAt: nowIso,
                    updatedByEmail: 'auto-gestao-latest',
                  };
                  await dirRef.set(newRecord, { merge: true });
                  access = {
                    isAdmin: true,
                    isPrimaryAdmin: false,
                    canAccessCambluMulher: false,
                    email: access.email,
                    name: newRecord.name,
                  };
                }
              }
            }
          }
        }
      }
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

  // Lista diretoras e diretores configurados (legível por qualquer admin ativo no /back)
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

  // Adiciona ou atualiza um(a) diretor(a) (restrito à conta institucional principal para impedir escalação de privilégio)
  router.post('/admin/directors', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode adicionar ou alterar diretores.`,
      });
      return;
    }
    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`directorsMutate_${decoded?.uid || 'admin'}`, 60, 10 * 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Limite temporário de alterações de diretoria atingido.' });
        return;
      }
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

  // Atualiza o status ativo ou a permissão do canal CAMBLU Mulher de um(a) diretor(a)
  router.patch('/admin/directors/:email', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode alterar permissões da diretoria.`,
      });
      return;
    }
    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`directorsMutate_${decoded?.uid || 'admin'}`, 60, 10 * 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Limite temporário de alterações de diretoria atingido.' });
        return;
      }
    }

    const emailLower = String(req.params.email || '').trim().toLowerCase();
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

  // Remove um(a) diretor(a) e revoga seus custom claims imediatamente
  router.delete('/admin/directors/:email', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode remover diretores.`,
      });
      return;
    }
    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`directorsMutate_${decoded?.uid || 'admin'}`, 60, 10 * 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Limite temporário de alterações de diretoria atingido.' });
        return;
      }
    }

    const emailLower = String(req.params.email || '').trim().toLowerCase();
    if (!isValidEmailStrict(emailLower) || emailLower === PRIMARY_ADMIN_EMAIL) {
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

  // Revoga automaticamente os acessos ao /back e ao CAMBLU Mulher da gestão anterior ao iniciar nova chapa
  router.post('/admin/directors/revoke-previous', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta institucional principal (${PRIMARY_ADMIN_EMAIL}) pode revogar acessos da gestão anterior.`,
      });
      return;
    }
    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`directorsRevoke_${decoded?.uid || 'admin'}`, 10, 10 * 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Limite temporário de revogações em lote atingido.' });
        return;
      }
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

  // Valida integrantes colados em massa ("Nome Completo, CPF, email") com assistência de IA e checagem determinística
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

  // Sincronização de backfill do índice atômico de CPFs (`cpfIndex`) para contas existentes
  router.post('/admin/backfill-cpf-index', async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isPrimaryAdmin) {
      res.status(403).json({
        error: `Apenas a conta principal (${PRIMARY_ADMIN_EMAIL}) pode sincronizar o índice de CPFs.`,
      });
      return;
    }
    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`cpfBackfill_${decoded?.uid || 'admin'}`, 5, 15 * 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Aguarde alguns minutos antes de sincronizar novamente o índice de CPFs.' });
        return;
      }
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
