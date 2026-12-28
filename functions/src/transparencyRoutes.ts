import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { GeminiAuthInput } from './geminiClient.js';
import { resolveAdminAccess } from './governance.js';
import { createAiHeavyRouteRateLimiter, type EnforceRateLimitFn } from './rateLimiters.js';
import {
  extractSafeGoogleSpreadsheetId,
  installAsyncErrorWrapper,
  sanitizeHeaderString,
} from './securityHelpers.js';
import { runTransparencyMonthAudit } from './transparencyAuditor.js';
import {
  categorizeTransparencyEntriesWithGemini,
  GEMINI_CATEGORIZER_MODEL,
  type CategorizableTransparencyEntry,
  type TransparencyEntryDirection,
} from './transparencyCategorizer.js';

const MAX_SHEET_RESPONSE_CHARS = 5_000_000;

function foldSheetTabName(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

async function fetchBoundedText(url: string): Promise<string | undefined> {
  const resp = await fetch(url, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) return undefined;
  const text = await resp.text();
  return text.length <= MAX_SHEET_RESPONSE_CHARS ? text : text.slice(0, MAX_SHEET_RESPONSE_CHARS);
}

export async function fetchGoogleSheetCsvsFromServer(
  spreadsheetUrl: string,
  monthSheet: string,
): Promise<{ overviewCsv?: string; monthCsv?: string }> {
  const spreadsheetId = extractSafeGoogleSpreadsheetId(spreadsheetUrl);
  if (!spreadsheetId) return {};

  // Prefixo fixo em docs.google.com com encodeURIComponent explícito e redirect:'error' (elimina SSRF)
  const encodedSheetId = encodeURIComponent(spreadsheetId);
  const htmlViewUrl = `https://docs.google.com/spreadsheets/d/${encodedSheetId}/htmlview`;
  const html = await fetchBoundedText(htmlViewUrl).catch(() => undefined);
  if (!html) return {};

  const tabs: Array<{ name: string; gid: number }> = [];
  const regex = /items\.push\(\{name:\s*"([^"]+)"[^}]*gid:\s*"([0-9]{1,15})"/g;
  let match = regex.exec(html);
  while (match) {
    const parsedGid = Number.parseInt(match[2], 10);
    if (Number.isSafeInteger(parsedGid) && parsedGid >= 0) {
      tabs.push({ name: match[1], gid: parsedGid });
    }
    match = regex.exec(html);
  }

  const overviewTab = tabs.find((t) => foldSheetTabName(t.name) === 'overview');
  const targetTab = tabs.find((t) => foldSheetTabName(t.name) === foldSheetTabName(monthSheet));

  const [overviewCsv, monthCsv] = await Promise.all([
    overviewTab
      ? fetchBoundedText(
          `https://docs.google.com/spreadsheets/d/${encodedSheetId}/export?format=csv&gid=${overviewTab.gid}`,
        ).catch(() => undefined)
      : Promise.resolve(undefined),
    targetTab
      ? fetchBoundedText(
          `https://docs.google.com/spreadsheets/d/${encodedSheetId}/export?format=csv&gid=${targetTab.gid}`,
        ).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  return { overviewCsv, monthCsv };
}

export function createTransparencyRouter(deps: {
  db: Firestore;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
  getServerGeminiAuth: () => GeminiAuthInput;
}): Router {
  const { db, verifyBearerToken, enforceRateLimit, getServerGeminiAuth } = deps;
  const router = installAsyncErrorWrapper(Router());
  const aiHeavyLimiter = createAiHeavyRouteRateLimiter();

  router.post('/transparency/categorize', aiHeavyLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autorizada pode categorizar a transparência.' });
      return;
    }

    const allowed = await enforceRateLimit(`transpCategorize_${decoded?.uid || 'admin'}`, 30, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de categorizações atingido. Aguarde alguns instantes.' });
      return;
    }

    const geminiAuth = getServerGeminiAuth();

    const body = (req.body || {}) as {
      entries?: Array<{
        id?: string;
        sheet?: string;
        year?: number;
        date?: string;
        type?: TransparencyEntryDirection;
        category?: string;
        description?: string;
        amountCents?: number;
        spreadsheetId?: string;
        createdAt?: string;
      }>;
      persist?: boolean;
      meta?: {
        spreadsheetUrl?: string;
        spreadsheetId?: string;
        previousSpreadsheetId?: string;
        previousSpreadsheetUrls?: string[];
        lastSyncedAt?: string;
        driveMinutesUrl?: string;
        currentBalanceCents?: number;
        projectedBalanceCents?: number;
        replaceSyncedSheetEntries?: boolean;
        replaceLegacyGsEntries?: boolean;
      };
    };

    try {
      const metaSpreadsheetId = body.meta?.spreadsheetId
        ? sanitizeHeaderString(body.meta.spreadsheetId, 80)
        : undefined;

      let sourceDocs: Array<{
        id: string;
        sheet: string;
        year: number;
        date: string;
        type: TransparencyEntryDirection;
        category: string;
        description: string;
        amountCents: number;
        spreadsheetId?: string;
        createdAt: string;
      }> = [];

      if (Array.isArray(body.entries) && body.entries.length > 0) {
        if (body.entries.length > 800) {
          res.status(400).json({ error: 'Limite máximo de 800 lançamentos por solicitação.' });
          return;
        }
        sourceDocs = body.entries
          .filter((e) => e && e.id && e.description && typeof e.amountCents === 'number')
          .map((e) => {
            const date = String(e.date || new Date().toISOString().slice(0, 10));
            const type: TransparencyEntryDirection =
              e.type === 'receita' || e.type === 'despesa' || e.type === 'ativo' || e.type === 'passivo'
                ? e.type
                : 'despesa';
            const entrySpreadsheetId =
              typeof e.spreadsheetId === 'string' && e.spreadsheetId.trim()
                ? sanitizeHeaderString(e.spreadsheetId, 80)
                : metaSpreadsheetId;
            return {
              id: sanitizeHeaderString(e.id, 120),
              sheet: sanitizeHeaderString(e.sheet || 'Geral', 60) || 'Geral',
              year: Number(e.year) || Number(date.slice(0, 4)) || new Date().getFullYear(),
              date: sanitizeHeaderString(date, 20),
              type,
              category: sanitizeHeaderString(e.category || '', 60),
              description: sanitizeHeaderString(e.description, 240),
              amountCents: Math.abs(Math.round(Number(e.amountCents) || 0)),
              ...(entrySpreadsheetId ? { spreadsheetId: entrySpreadsheetId } : {}),
              createdAt: String(e.createdAt || `${date}T12:00:00.000Z`),
            };
          });
      } else {
        const snap = await db.collection('transparencyEntries').get();
        sourceDocs = snap.docs.map((d) => {
          const data = d.data();
          const date = String(data.date || new Date().toISOString().slice(0, 10));
          return {
            id: d.id,
            sheet: String(data.sheet || 'Geral'),
            year: Number(data.year) || Number(date.slice(0, 4)) || new Date().getFullYear(),
            date,
            type: (data.type as TransparencyEntryDirection) || 'despesa',
            category: String(data.category || ''),
            description: String(data.description || ''),
            amountCents: Math.abs(Number(data.amountCents) || 0),
            ...(typeof data.spreadsheetId === 'string' && data.spreadsheetId
              ? { spreadsheetId: data.spreadsheetId }
              : {}),
            createdAt: String(data.createdAt || `${date}T12:00:00.000Z`),
          };
        });
      }

      const categorizable: CategorizableTransparencyEntry[] = sourceDocs.map((e) => ({
        id: e.id,
        sheet: e.sheet,
        date: e.date,
        type: e.type,
        description: e.description,
        amountCents: e.amountCents,
        category: e.category,
      }));

      const aiResult = await categorizeTransparencyEntriesWithGemini(categorizable, geminiAuth);
      const categorizedEntries = sourceDocs.map((entry) => ({
        ...entry,
        category: aiResult.assignments[entry.id] || entry.category || 'Administrativo & Financeiro',
      }));

      const shouldPersist = body.persist !== false;
      const categorizedAt = new Date().toISOString();

      if (shouldPersist) {
        const incomingIds = new Set(categorizedEntries.map((e) => e.id));
        const ops: Array<{ type: 'set'; id: string; data: Record<string, unknown> } | { type: 'delete'; id: string }> =
          [];
        const preservedCategories = new Set<string>();

        if (body.meta?.replaceSyncedSheetEntries) {
          const targetSpreadsheetId = metaSpreadsheetId || '';
          const previousSpreadsheetId = body.meta?.previousSpreadsheetId
            ? sanitizeHeaderString(body.meta.previousSpreadsheetId, 80)
            : '';
          const isNewSpreadsheet = Boolean(
            previousSpreadsheetId && targetSpreadsheetId && previousSpreadsheetId !== targetSpreadsheetId,
          );
          const replaceLegacyGsEntries = body.meta?.replaceLegacyGsEntries === true && !isNewSpreadsheet;

          const existingSnap = await db.collection('transparencyEntries').get();
          existingSnap.docs.forEach((docSnap) => {
            if (incomingIds.has(docSnap.id)) return;
            const docData = docSnap.data();
            const docSpreadsheetId = typeof docData.spreadsheetId === 'string' ? docData.spreadsheetId : '';

            if (targetSpreadsheetId && docSpreadsheetId === targetSpreadsheetId) {
              ops.push({ type: 'delete', id: docSnap.id });
              return;
            }
            if (!docSpreadsheetId && docSnap.id.startsWith('gs-') && (replaceLegacyGsEntries || !targetSpreadsheetId)) {
              ops.push({ type: 'delete', id: docSnap.id });
              return;
            }

            if (!docSpreadsheetId && isNewSpreadsheet && previousSpreadsheetId) {
              ops.push({ type: 'set', id: docSnap.id, data: { spreadsheetId: previousSpreadsheetId } });
            }
            if (typeof docData.category === 'string' && docData.category.trim()) {
              preservedCategories.add(docData.category.trim());
            }
          });
        }

        categorizedEntries.forEach((entry) => {
          ops.push({ type: 'set', id: entry.id, data: entry });
        });

        for (let i = 0; i < ops.length; i += 400) {
          const batch = db.batch();
          const chunk = ops.slice(i, i + 400);
          for (const op of chunk) {
            const ref = db.collection('transparencyEntries').doc(op.id);
            if (op.type === 'delete') batch.delete(ref);
            else batch.set(ref, op.data, { merge: true });
          }
          await batch.commit();
        }

        const mergedSavedCategories = Array.from(
          new Set([...preservedCategories, ...aiResult.categories].filter(Boolean)),
        ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

        const publicPatch: Record<string, unknown> = {
          savedCategories: mergedSavedCategories,
          aiCategorizationModel: GEMINI_CATEGORIZER_MODEL,
          aiCategorizedAt: categorizedAt,
          updatedAt: categorizedAt,
        };
        if (body.meta?.spreadsheetUrl) publicPatch.spreadsheetUrl = sanitizeHeaderString(body.meta.spreadsheetUrl, 400);
        if (Array.isArray(body.meta?.previousSpreadsheetUrls) && body.meta.previousSpreadsheetUrls.length > 0) {
          publicPatch.previousSpreadsheetUrls = body.meta.previousSpreadsheetUrls
            .map((u) => sanitizeHeaderString(u, 300))
            .filter(Boolean);
        }
        if (body.meta?.lastSyncedAt) publicPatch.lastSyncedAt = sanitizeHeaderString(body.meta.lastSyncedAt, 50);
        if (body.meta?.driveMinutesUrl) {
          publicPatch.driveMinutesUrl = sanitizeHeaderString(body.meta.driveMinutesUrl, 400);
        }

        const configPatch: Record<string, unknown> = { ...publicPatch };
        if (
          typeof body.meta?.currentBalanceCents === 'number' &&
          Number.isFinite(body.meta.currentBalanceCents)
        ) {
          const roundedBalance = Math.round(body.meta.currentBalanceCents);
          publicPatch.currentBalanceCents = roundedBalance;
          configPatch.currentBalanceCents = roundedBalance;
        }
        if (
          typeof body.meta?.projectedBalanceCents === 'number' &&
          Number.isFinite(body.meta.projectedBalanceCents)
        ) {
          configPatch.projectedBalanceCents = Math.round(body.meta.projectedBalanceCents);
        }

        await Promise.all([
          db.collection('transparencyMeta').doc('public').set(publicPatch, { merge: true }),
          db.collection('transparencyMeta').doc('config').set(configPatch, { merge: true }),
        ]);
      }

      res.json({
        ok: true,
        model: aiResult.model,
        categories: aiResult.categories,
        assignments: aiResult.assignments,
        entries: categorizedEntries,
        persisted: shouldPersist,
        categorizedAt,
      });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/transparency/categorize', {
        origin: 'functions -> /api/transparency/categorize',
        message: (err as Error)?.message,
        stack: (err as Error)?.stack,
      });
      res.status(502).json({
        error: 'Não foi possível concluir a categorização automática da transparência no momento.',
      });
    }
  });

  router.post('/transparency/audit-month', aiHeavyLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autorizada pode auditar a transparência.' });
      return;
    }

    const allowed = await enforceRateLimit(`transpAudit_${decoded?.uid || 'admin'}`, 30, 10 * 60 * 1000);
    if (!allowed) {
      res.status(429).json({ error: 'Limite temporário de auditorias atingido. Aguarde alguns instantes.' });
      return;
    }

    const geminiAuth = getServerGeminiAuth();

    const body = (req.body || {}) as {
      monthSheet?: string;
      spreadsheetUrl?: string;
      overviewCsv?: string;
      monthCsv?: string;
      entries?: Array<{
        id?: string;
        sheet?: string;
        date?: string;
        type?: TransparencyEntryDirection;
        category?: string;
        description?: string;
        amountCents?: number;
      }>;
    };

    const monthSheet = sanitizeHeaderString(body.monthSheet || '', 60);
    if (!monthSheet) {
      res.status(400).json({ error: 'monthSheet obrigatório.' });
      return;
    }

    try {
      let entries: CategorizableTransparencyEntry[] = [];
      if (Array.isArray(body.entries)) {
        entries = body.entries
          .filter((e) => e && e.id && e.description && typeof e.amountCents === 'number')
          .slice(0, 300)
          .map((e) => ({
            id: sanitizeHeaderString(e.id, 120),
            sheet: sanitizeHeaderString(e.sheet || monthSheet, 60) || monthSheet,
            date: sanitizeHeaderString(e.date || '2026-01-01', 20),
            type:
              e.type === 'receita' || e.type === 'despesa' || e.type === 'ativo' || e.type === 'passivo'
                ? e.type
                : 'despesa',
            category: sanitizeHeaderString(e.category || '', 60),
            description: sanitizeHeaderString(e.description, 240),
            amountCents: Math.abs(Math.round(Number(e.amountCents) || 0)),
          }));
      } else {
        const snap = await db.collection('transparencyEntries').where('sheet', '==', monthSheet).get();
        entries = snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            sheet: String(data.sheet || monthSheet),
            date: String(data.date || '2026-01-01'),
            type: (data.type as TransparencyEntryDirection) || 'despesa',
            category: String(data.category || ''),
            description: String(data.description || ''),
            amountCents: Math.abs(Number(data.amountCents) || 0),
          };
        });
      }

      let overviewCsv = typeof body.overviewCsv === 'string' ? body.overviewCsv.slice(0, 12_000) : undefined;
      let monthCsv = typeof body.monthCsv === 'string' ? body.monthCsv.slice(0, 20_000) : undefined;

      if ((!overviewCsv || !monthCsv) && body.spreadsheetUrl) {
        const fetched = await fetchGoogleSheetCsvsFromServer(body.spreadsheetUrl, monthSheet);
        overviewCsv = overviewCsv || fetched.overviewCsv;
        monthCsv = monthCsv || fetched.monthCsv;
      }

      const result = await runTransparencyMonthAudit(
        { monthSheet, entries, overviewCsv, monthCsv },
        geminiAuth,
      );

      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em /api/transparency/audit-month', {
        origin: 'functions -> /api/transparency/audit-month',
        monthSheet,
        message: (err as Error)?.message,
        stack: (err as Error)?.stack,
      });
      res.status(502).json({
        error: 'Não foi possível concluir a conferência automática da planilha no momento.',
      });
    }
  });

  return router;
}
