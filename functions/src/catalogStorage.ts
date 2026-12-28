import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import { resolveAdminAccess } from './governance.js';
import { AppHttpError, installAsyncErrorWrapper, resolveSafeHttpError } from './securityHelpers.js';
import { createAdminRouteRateLimiter, createPublicReadRateLimiter } from './rateLimiters.js';

export const LIGAS_CATALOG_PATH = 'catalog/ligas.json';
export const GESTOES_ARCHIVE_CATALOG_PATH = 'catalog/gestoes-archive.json';
export const LIGAS_BACKUP_PREFIX = 'catalog-backups/ligas';
export const GESTOES_BACKUP_PREFIX = 'catalog-backups/gestoes-archive';

const ALLOWED_LIGA_AREAS = new Set([
  'Clínica',
  'Cirúrgica',
  'Saúde Coletiva & Mental',
  'Pediatria & GO',
  'Diagnóstico & Básicas',
]);

export interface CatalogEnvelope<T> {
  schemaVersion: 1;
  version: number;
  updatedAt: string;
  updatedBy: string;
  count: number;
  items: T[];
}

export interface LigaCatalogItem {
  id: string;
  acronym: string;
  name: string;
  area: 'Clínica' | 'Cirúrgica' | 'Saúde Coletiva & Mental' | 'Pediatria & GO' | 'Diagnóstico & Básicas';
  instagramUrl: string;
  instagramHandle: string;
  logoUrl?: string;
  shape: string;
  description?: string;
}

export interface GestaoCatalogMember {
  id: string;
  name: string;
  cargo: string;
  instagram?: string;
  photoUrl: string;
  shape: string;
}

export interface GestaoCatalogTerm {
  id: string;
  year: number;
  chapaName: string;
  instagram?: string;
  mission?: string;
  proposals?: string[];
  members: GestaoCatalogMember[];
  createdAt?: string;
}

export interface CatalogStorageRouterDeps {
  db: Firestore;
  storageAdmin: Storage;
  storageBucket: string;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit?: (bucketKey: string, limit: number, windowMs: number) => Promise<boolean>;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeOptionalUrl(raw: unknown, maxLen = 1500): string | undefined {
  const val = String(raw ?? '').trim().slice(0, maxLen);
  if (!val) return undefined;
  if (val.startsWith('https://') || val.startsWith('/') || val.startsWith('data:image/svg+xml')) {
    return val;
  }
  return undefined;
}

function sanitizeSlugId(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 64);
}

function extractTermTimestamp(term: Pick<GestaoCatalogTerm, 'id' | 'createdAt'>): number {
  if (term.createdAt) {
    const parsed = Date.parse(term.createdAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  const match = term.id.match(/^gestao-\d{4}-([a-z0-9]+)$/i);
  if (match?.[1]) {
    const decoded = Number.parseInt(match[1], 36);
    if (Number.isFinite(decoded)) return decoded;
  }
  return 0;
}

function sortGestaoTermsDesc<T extends Pick<GestaoCatalogTerm, 'id' | 'year' | 'createdAt'>>(terms: T[]): T[] {
  return [...terms].sort((a, b) => {
    if (b.year !== a.year) return b.year - a.year;
    const tsDiff = extractTermTimestamp(b) - extractTermTimestamp(a);
    if (tsDiff !== 0) return tsDiff;
    return b.id.localeCompare(a.id);
  });
}

function sanitizeLigaInput(raw: Record<string, unknown>, existing?: LigaCatalogItem): LigaCatalogItem | null {
  const acronym = sanitizeText(raw.acronym, 32).toUpperCase();
  const name = sanitizeText(raw.name, 180);
  const id = sanitizeSlugId(raw.id || acronym);
  if (!id || !acronym || name.length < 2) return null;

  const rawArea = sanitizeText(raw.area, 60);
  const area = (ALLOWED_LIGA_AREAS.has(rawArea) ? rawArea : existing?.area || 'Clínica') as LigaCatalogItem['area'];

  const rawHandle = sanitizeText(raw.instagramHandle, 80);
  const cleanHandle = rawHandle
    ? rawHandle.startsWith('@')
      ? rawHandle
      : `@${rawHandle}`
    : existing?.instagramHandle || `@${id}furb`;

  const rawInstaUrl = sanitizeOptionalUrl(raw.instagramUrl, 300);
  const instagramUrl =
    rawInstaUrl && rawInstaUrl.startsWith('https://')
      ? rawInstaUrl
      : `https://www.instagram.com/${cleanHandle.replace(/^@+/, '')}/`;

  const incomingLogo = sanitizeOptionalUrl(raw.logoUrl, 1500);
  const logoUrl = incomingLogo || existing?.logoUrl;

  const fallbackShapes = [
    'squircle',
    'clover4',
    'arch',
    'flower',
    'clover8',
    'gem',
    'pill',
    'sunny',
    'circle',
    'cookie-9',
    'soft-burst',
    'puffy',
    'very-sunny',
    'cookie-4',
  ] as const;
  let idHash = 0;
  for (let i = 0; i < id.length; i += 1) {
    idHash = (idHash * 31 + id.charCodeAt(i)) >>> 0;
  }
  const shape = sanitizeText(raw.shape, 32) || existing?.shape || fallbackShapes[idHash % fallbackShapes.length];
  const description = sanitizeText(raw.description, 600) || existing?.description;

  return {
    id,
    acronym,
    name,
    area,
    instagramHandle: cleanHandle,
    instagramUrl,
    ...(logoUrl ? { logoUrl } : {}),
    shape,
    ...(description ? { description } : {}),
  };
}

function sanitizeGestaoTermInput(raw: Record<string, unknown>, fallbackId?: string): GestaoCatalogTerm | null {
  const id = sanitizeSlugId(raw.id || fallbackId);
  const year = Math.round(Number(raw.year));
  const chapaName = sanitizeText(raw.chapaName, 160);
  if (!id || !Number.isFinite(year) || year < 1990 || year > 2100 || !chapaName) return null;

  const rawMembers = Array.isArray(raw.members) ? raw.members : [];
  const members: GestaoCatalogMember[] = [];
  for (const item of rawMembers.slice(0, 120)) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Record<string, unknown>;
    const memberId = sanitizeSlugId(m.id);
    const memberName = sanitizeText(m.name, 140);
    const cargo = sanitizeText(m.cargo, 100);
    if (!memberId || !memberName || !cargo) continue;
    const photoUrl = sanitizeOptionalUrl(m.photoUrl, 2000) || '';
    const instagram = sanitizeText(m.instagram, 160) || undefined;
    const shape = sanitizeText(m.shape, 32) || 'squircle';
    members.push({
      id: memberId,
      name: memberName,
      cargo,
      ...(instagram ? { instagram } : {}),
      photoUrl,
      shape,
    });
  }

  const instagram = sanitizeOptionalUrl(raw.instagram, 300);
  const mission = sanitizeText(raw.mission, 2000) || undefined;
  const proposals = Array.isArray(raw.proposals)
    ? raw.proposals.map((p) => sanitizeText(p, 400)).filter(Boolean).slice(0, 40)
    : undefined;
  const createdAt = sanitizeText(raw.createdAt, 50) || undefined;

  return {
    id,
    year,
    chapaName,
    ...(instagram ? { instagram } : {}),
    ...(mission ? { mission } : {}),
    ...(proposals && proposals.length > 0 ? { proposals } : {}),
    members,
    ...(createdAt ? { createdAt } : {}),
  };
}

async function readCatalogEnvelope<T>(
  storageAdmin: Storage,
  storageBucket: string,
  objectPath: string,
): Promise<CatalogEnvelope<T> | null> {
  try {
    const bucket = storageAdmin.bucket(storageBucket);
    const [bytes] = await bucket.file(objectPath).download();
    const parsed = JSON.parse(bytes.toString('utf8')) as Partial<CatalogEnvelope<T>>;
    if (!Array.isArray(parsed.items)) return null;
    return {
      schemaVersion: 1,
      version: typeof parsed.version === 'number' && parsed.version >= 1 ? Math.round(parsed.version) : 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
      updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : 'system',
      count: parsed.items.length,
      items: parsed.items,
    };
  } catch (err) {
    const code = (err as { code?: number | string })?.code;
    if (code === 404 || code === '404') return null;
    throw err;
  }
}

async function writeCatalogWithBackup<T>(params: {
  storageAdmin: Storage;
  storageBucket: string;
  objectPath: string;
  backupPrefix: string;
  nextItems: T[];
  actorEmail: string;
  previousEnvelope: CatalogEnvelope<T> | null;
}): Promise<CatalogEnvelope<T>> {
  const { storageAdmin, storageBucket, objectPath, backupPrefix, nextItems, actorEmail, previousEnvelope } = params;

  if (!Array.isArray(nextItems) || nextItems.length === 0) {
    throw new AppHttpError(400, 'Operação bloqueada: não é permitido gravar um catálogo vazio no Storage.');
  }

  const bucket = storageAdmin.bucket(storageBucket);
  const nowIso = new Date().toISOString();
  const safeStamp = nowIso.replace(/[:.]/g, '-');

  // Snapshot automático imutável antes de qualquer sobrescrita
  if (previousEnvelope && previousEnvelope.items.length > 0) {
    const backupPath = `${backupPrefix}/${safeStamp}-v${previousEnvelope.version}.json`;
    await bucket.file(backupPath).save(JSON.stringify(previousEnvelope, null, 2), {
      resumable: false,
      contentType: 'application/json; charset=utf-8',
      metadata: {
        cacheControl: 'private, max-age=31536000',
      },
    });
  }

  const nextEnvelope: CatalogEnvelope<T> = {
    schemaVersion: 1,
    version: (previousEnvelope?.version || 0) + 1,
    updatedAt: nowIso,
    updatedBy: actorEmail,
    count: nextItems.length,
    items: nextItems,
  };

  await bucket.file(objectPath).save(JSON.stringify(nextEnvelope, null, 2), {
    resumable: false,
    contentType: 'application/json; charset=utf-8',
    metadata: {
      cacheControl: 'public, max-age=60, stale-while-revalidate=300',
    },
  });

  return nextEnvelope;
}

export function createCatalogStorageRouter(deps: CatalogStorageRouterDeps): Router {
  const router = installAsyncErrorWrapper(Router());
  const publicReadLimiter = createPublicReadRateLimiter();
  const adminLimiter = createAdminRouteRateLimiter();
  const { db, storageAdmin, storageBucket, verifyBearerToken, enforceRateLimit } = deps;

  // Leitura pública do catálogo de ligas no Storage (com fallback transparente para Firestore)
  router.get('/catalog/ligas', publicReadLimiter, async (_req: Request, res: Response) => {
    try {
      const envelope = await readCatalogEnvelope<LigaCatalogItem>(storageAdmin, storageBucket, LIGAS_CATALOG_PATH);
      if (envelope && envelope.items.length > 0) {
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        res.json({ ok: true, source: 'storage', ...envelope });
        return;
      }

      const snap = await db.collection('ligas').get();
      const items = snap.docs
        .map((d) => sanitizeLigaInput({ id: d.id, ...(d.data() as Record<string, unknown>) }))
        .filter((item): item is LigaCatalogItem => Boolean(item));
      res.setHeader('Cache-Control', 'public, max-age=30');
      res.json({
        ok: true,
        source: 'firestore-fallback',
        schemaVersion: 1,
        version: 0,
        updatedAt: new Date().toISOString(),
        updatedBy: 'firestore',
        count: items.length,
        items,
      });
    } catch (err) {
      console.error('[CAMBLU-CATALOG] Erro em GET /api/catalog/ligas', err);
      res.status(500).json({ error: 'Não foi possível carregar o catálogo de ligas.' });
    }
  });

  // Upsert individual seguro de uma Liga Acadêmica no Storage (com backup automático e proteção anti-wipe)
  router.post('/catalog/ligas', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação obrigatória.' });
      return;
    }

    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria pode editar o catálogo de ligas.' });
      return;
    }

    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`catalogLigas_${decoded.uid}`, 30, 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Muitas atualizações em sequência. Aguarde alguns instantes.' });
        return;
      }
    }

    try {
      const rawBody = (req.body?.liga && typeof req.body.liga === 'object' ? req.body.liga : req.body) as Record<
        string,
        unknown
      >;
      if (!rawBody || typeof rawBody !== 'object') {
        res.status(400).json({ error: 'Dados da liga ausentes.' });
        return;
      }

      const prevEnvelope = await readCatalogEnvelope<LigaCatalogItem>(storageAdmin, storageBucket, LIGAS_CATALOG_PATH);
      let currentItems: LigaCatalogItem[] = prevEnvelope?.items || [];

      // Se o catálogo no Storage ainda não foi inicializado, preserva itens existentes no Firestore antes de aplicar o upsert
      if (currentItems.length === 0) {
        const snap = await db.collection('ligas').get();
        currentItems = snap.docs
          .map((d) => sanitizeLigaInput({ id: d.id, ...(d.data() as Record<string, unknown>) }))
          .filter((item): item is LigaCatalogItem => Boolean(item));
      }

      const incomingId = sanitizeSlugId(rawBody.id || rawBody.acronym);
      const existing = currentItems.find((l) => l.id === incomingId);
      const sanitized = sanitizeLigaInput(rawBody, existing);
      if (!sanitized) {
        res.status(400).json({ error: 'Sigla e nome completo da liga são obrigatórios.' });
        return;
      }

      const nextItems = existing
        ? currentItems.map((l) => (l.id === sanitized.id ? sanitized : l))
        : [...currentItems, sanitized];
      nextItems.sort((a, b) => a.acronym.localeCompare(b.acronym, 'pt-BR'));

      const written = await writeCatalogWithBackup({
        storageAdmin,
        storageBucket,
        objectPath: LIGAS_CATALOG_PATH,
        backupPrefix: LIGAS_BACKUP_PREFIX,
        nextItems,
        actorEmail: access.email || decoded.uid,
        previousEnvelope: prevEnvelope,
      });

      res.json({
        ok: true,
        liga: sanitized,
        ...written,
      });
    } catch (err) {
      console.error('[CAMBLU-CATALOG] Erro em POST /api/catalog/ligas', err);
      const safeErr = resolveSafeHttpError(err, 'Falha ao salvar liga no Storage.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Leitura pública do acervo de gestões passadas no Storage
  router.get('/catalog/gestoes-archive', publicReadLimiter, async (_req: Request, res: Response) => {
    try {
      const envelope = await readCatalogEnvelope<GestaoCatalogTerm>(
        storageAdmin,
        storageBucket,
        GESTOES_ARCHIVE_CATALOG_PATH,
      );
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      res.json({
        ok: true,
        source: envelope ? 'storage' : 'empty',
        schemaVersion: 1,
        version: envelope?.version || 0,
        updatedAt: envelope?.updatedAt || new Date(0).toISOString(),
        updatedBy: envelope?.updatedBy || 'system',
        count: envelope?.items.length || 0,
        items: envelope?.items || [],
      });
    } catch (err) {
      console.error('[CAMBLU-CATALOG] Erro em GET /api/catalog/gestoes-archive', err);
      res.status(500).json({ error: 'Não foi possível carregar o acervo de gestões passadas.' });
    }
  });

  // Atualiza uma gestão já arquivada no Storage (com backup automático antes da gravação)
  router.put('/catalog/gestoes-archive/:gestaoId', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação obrigatória.' });
      return;
    }

    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria pode editar gestões arquivadas.' });
      return;
    }

    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`catalogGestaoEdit_${decoded.uid}`, 20, 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Muitas atualizações em sequência. Aguarde alguns instantes.' });
        return;
      }
    }

    try {
      const gestaoId = sanitizeSlugId(req.params.gestaoId);
      const rawBody = (req.body?.gestao && typeof req.body.gestao === 'object' ? req.body.gestao : req.body) as Record<
        string,
        unknown
      >;
      const sanitized = sanitizeGestaoTermInput(rawBody || {}, gestaoId);
      if (!sanitized || sanitized.id !== gestaoId) {
        res.status(400).json({ error: 'Dados da gestão arquivada inválidos.' });
        return;
      }

      const prevEnvelope = await readCatalogEnvelope<GestaoCatalogTerm>(
        storageAdmin,
        storageBucket,
        GESTOES_ARCHIVE_CATALOG_PATH,
      );
      const existingItems = prevEnvelope?.items || [];
      const exists = existingItems.some((item) => item.id === gestaoId);
      const nextItems = sortGestaoTermsDesc(
        exists
          ? existingItems.map((item) => (item.id === gestaoId ? sanitized : item))
          : [...existingItems, sanitized],
      );

      const written = await writeCatalogWithBackup({
        storageAdmin,
        storageBucket,
        objectPath: GESTOES_ARCHIVE_CATALOG_PATH,
        backupPrefix: GESTOES_BACKUP_PREFIX,
        nextItems,
        actorEmail: access.email || decoded.uid,
        previousEnvelope: prevEnvelope,
      });

      res.json({
        ok: true,
        gestao: sanitized,
        ...written,
      });
    } catch (err) {
      console.error('[CAMBLU-CATALOG] Erro em PUT /api/catalog/gestoes-archive/:gestaoId', err);
      const safeErr = resolveSafeHttpError(err, 'Falha ao atualizar gestão arquivada.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Arquiva todas as gestões passadas do Firestore para o Storage, mantendo APENAS a gestão mais recente no Firestore
  router.post('/catalog/gestoes/archive', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    if (!decoded) {
      res.status(401).json({ error: 'Autenticação obrigatória.' });
      return;
    }

    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria pode arquivar gestões passadas.' });
      return;
    }

    if (enforceRateLimit) {
      const allowed = await enforceRateLimit(`catalogGestaoArchive_${decoded.uid}`, 10, 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Muitas solicitações de arquivamento. Aguarde alguns instantes.' });
        return;
      }
    }

    try {
      const snap = await db.collection('gestoes').get();
      const firestoreTerms = sortGestaoTermsDesc(
        snap.docs
          .map((d) => sanitizeGestaoTermInput({ id: d.id, ...(d.data() as Record<string, unknown>) }, d.id))
          .filter((item): item is GestaoCatalogTerm => Boolean(item)),
      );

      if (firestoreTerms.length <= 1) {
        const existingEnvelope = await readCatalogEnvelope<GestaoCatalogTerm>(
          storageAdmin,
          storageBucket,
          GESTOES_ARCHIVE_CATALOG_PATH,
        );
        res.json({
          ok: true,
          keptInFirestoreId: firestoreTerms[0]?.id || null,
          archivedIds: [],
          version: existingEnvelope?.version || 0,
          updatedAt: existingEnvelope?.updatedAt || new Date().toISOString(),
          items: existingEnvelope?.items || [],
        });
        return;
      }

      const [latestTerm, ...pastTerms] = firestoreTerms;
      const prevEnvelope = await readCatalogEnvelope<GestaoCatalogTerm>(
        storageAdmin,
        storageBucket,
        GESTOES_ARCHIVE_CATALOG_PATH,
      );

      const mergedById = new Map<string, GestaoCatalogTerm>();
      for (const item of prevEnvelope?.items || []) {
        mergedById.set(item.id, item);
      }
      for (const past of pastTerms) {
        mergedById.set(past.id, past);
      }
      // Garante que a gestão mais recente fique apenas no Firestore
      mergedById.delete(latestTerm.id);

      const nextArchiveItems = sortGestaoTermsDesc(Array.from(mergedById.values()));

      // 1. Grava primeiro no Storage (com backup automático da versão anterior)
      const written = await writeCatalogWithBackup({
        storageAdmin,
        storageBucket,
        objectPath: GESTOES_ARCHIVE_CATALOG_PATH,
        backupPrefix: GESTOES_BACKUP_PREFIX,
        nextItems: nextArchiveItems,
        actorEmail: access.email || decoded.uid,
        previousEnvelope: prevEnvelope,
      });

      // 2. Verifica leitura do arquivo gravado no Storage antes de remover as gestões passadas do Firestore
      const verified = await readCatalogEnvelope<GestaoCatalogTerm>(
        storageAdmin,
        storageBucket,
        GESTOES_ARCHIVE_CATALOG_PATH,
      );
      if (!verified || verified.items.length < pastTerms.length) {
        throw new AppHttpError(
          502,
          'Verificação pós-escrita no Storage falhou; documentos do Firestore foram preservados.',
        );
      }

      // 3. Remove apenas as gestões já confirmadas no Storage, mantendo a mais recente no Firestore
      const batch = db.batch();
      for (const past of pastTerms) {
        batch.delete(db.collection('gestoes').doc(past.id));
      }
      await batch.commit();

      res.json({
        ok: true,
        keptInFirestoreId: latestTerm.id,
        archivedIds: pastTerms.map((t) => t.id),
        ...written,
      });
    } catch (err) {
      console.error('[CAMBLU-CATALOG] Erro em POST /api/catalog/gestoes/archive', err);
      const safeErr = resolveSafeHttpError(err, 'Falha ao arquivar gestões passadas.', 500);
      res.status(safeErr.status).json({ error: safeErr.message });
    }
  });

  // Saldo atual público da Transparência (auto-cura transparencyMeta/public a partir de transparencyMeta/config)
  router.get('/transparency/public-balance', publicReadLimiter, async (req: Request, res: Response) => {
    if (enforceRateLimit) {
      const ip = String(req.ip || 'anon').replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64);
      const allowed = await enforceRateLimit(`publicBalance_${ip}`, 60, 60 * 1000);
      if (!allowed) {
        res.status(429).json({ error: 'Limite temporário de consultas atingido.' });
        return;
      }
    }

    try {
      const publicRef = db.collection('transparencyMeta').doc('public');
      const publicSnap = await publicRef.get();
      const publicData = publicSnap.exists ? (publicSnap.data() as Record<string, unknown>) : {};

      if (typeof publicData.currentBalanceCents === 'number' && Number.isFinite(publicData.currentBalanceCents)) {
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        res.json({
          ok: true,
          currentBalanceCents: Math.round(publicData.currentBalanceCents),
          updatedAt: typeof publicData.updatedAt === 'string' ? publicData.updatedAt : null,
          backfilled: false,
        });
        return;
      }

      const configSnap = await db.collection('transparencyMeta').doc('config').get();
      const configData = configSnap.exists ? (configSnap.data() as Record<string, unknown>) : {};
      const balance =
        typeof configData.currentBalanceCents === 'number' && Number.isFinite(configData.currentBalanceCents)
          ? Math.round(configData.currentBalanceCents)
          : 0;

      if (typeof configData.currentBalanceCents === 'number' && Number.isFinite(configData.currentBalanceCents)) {
        await publicRef.set(
          {
            currentBalanceCents: balance,
            ...(typeof configData.updatedAt === 'string' ? { updatedAt: configData.updatedAt } : {}),
          },
          { merge: true },
        );
      }

      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      res.json({
        ok: true,
        currentBalanceCents: balance,
        updatedAt: typeof configData.updatedAt === 'string' ? configData.updatedAt : null,
        backfilled: typeof configData.currentBalanceCents === 'number',
      });
    } catch (err) {
      console.error('[CAMBLU-TRANSPARENCY] Erro em GET /api/transparency/public-balance', err);
      res.status(500).json({ error: 'Não foi possível consultar o saldo público da transparência.' });
    }
  });

  return router;
}
