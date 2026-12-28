import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import type { Request, RequestHandler } from 'express';

export function getClientIp(req: Request): string {
  const raw = req.ip || '127.0.0.1';
  return raw.replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64) || 'unknown';
}

function buildIpRateLimitKey(req: Request): string {
  const rawIp = typeof req.ip === 'string' && req.ip.trim() ? req.ip.trim() : '127.0.0.1';
  try {
    return ipKeyGenerator(rawIp);
  } catch {
    return getClientIp(req);
  }
}

export function createIpRateLimiter(options: {
  windowMs: number;
  max: number;
  errorMessage?: string;
}): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    validate: false,
    keyGenerator: (req) => buildIpRateLimitKey(req),
    handler: (_req, res) => {
      res.status(429).json({
        error:
          options.errorMessage ||
          'Muitas requisições em sequência a partir deste endereço. Aguarde alguns instantes e tente novamente.',
      });
    },
  });
}

// Fábricas de limitadores isolados por roteador (evita interferência entre domínios e vazamento entre testes)
export const createApiBaselineRateLimiter = (): RequestHandler =>
  createIpRateLimiter({ windowMs: 60 * 1000, max: 300 });

export const createPublicReadRateLimiter = (): RequestHandler =>
  createIpRateLimiter({ windowMs: 60 * 1000, max: 120 });

export const createAuthMutationRateLimiter = (): RequestHandler =>
  createIpRateLimiter({ windowMs: 60 * 1000, max: 60 });

export const createAdminRouteRateLimiter = (): RequestHandler =>
  createIpRateLimiter({ windowMs: 60 * 1000, max: 90 });

export const createCheckinRateLimiter = (): RequestHandler =>
  createIpRateLimiter({
    windowMs: 60 * 1000,
    max: 300,
    errorMessage: 'Muitas leituras de credenciamento em sequência. Aguarde alguns segundos.',
  });

export const createAiHeavyRouteRateLimiter = (): RequestHandler =>
  createIpRateLimiter({ windowMs: 10 * 60 * 1000, max: 60 });

export const createStrictPinAndLookupLimiter = (): RequestHandler =>
  createIpRateLimiter({ windowMs: 10 * 60 * 1000, max: 45 });

export type EnforceRateLimitFn = (
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
  options?: { failClosed?: boolean },
) => Promise<boolean>;

interface MemoryRateBucket {
  windowStartMs: number;
  count: number;
}

const MAX_MEMORY_BUCKETS = 4000;

function pruneExpiredBuckets(buckets: Map<string, MemoryRateBucket>, now: number, windowMs: number): void {
  if (buckets.size <= MAX_MEMORY_BUCKETS) return;
  for (const [k, b] of buckets.entries()) {
    if (now - b.windowStartMs >= windowMs) {
      buckets.delete(k);
    }
    if (buckets.size <= MAX_MEMORY_BUCKETS / 2) return;
  }
  // Remoção FIFO de excedentes caso todos ainda estejam dentro da janela
  for (const k of buckets.keys()) {
    buckets.delete(k);
    if (buckets.size <= MAX_MEMORY_BUCKETS / 2) return;
  }
}

function checkMemoryFallbackBucket(
  buckets: Map<string, MemoryRateBucket>,
  safeKey: string,
  maxRequests: number,
  windowMs: number,
  now: number,
): boolean {
  pruneExpiredBuckets(buckets, now, windowMs);
  const existing = buckets.get(safeKey);
  if (!existing || now - existing.windowStartMs >= windowMs) {
    buckets.set(safeKey, { windowStartMs: now, count: 1 });
    return true;
  }
  if (existing.count >= maxRequests) {
    return false;
  }
  existing.count += 1;
  return true;
}

/**
 * Cria o controlador persistente de taxa em Firestore (`rateLimits/{bucketKey}`),
 * com cache local isolado por instância e fallback em memória sob contenção (`ABORTED`),
 * atualizando o estado local apenas após commit bem-sucedido da transação.
 */
export function createFirestoreRateLimiter(db: Firestore): EnforceRateLimitFn {
  const memoryFallbackBuckets = new Map<string, MemoryRateBucket>();

  return async function enforceRateLimit(
    bucketKey: string,
    maxRequests: number,
    windowMs: number,
    options?: { failClosed?: boolean },
  ): Promise<boolean> {
    const safeKey = bucketKey.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140);
    const now = Date.now();

    const memPre = memoryFallbackBuckets.get(safeKey);
    if (memPre && now - memPre.windowStartMs < windowMs && memPre.count >= maxRequests) {
      return false;
    }

    const ref = db.collection('rateLimits').doc(safeKey);
    const expiresAt = Timestamp.fromMillis(now + Math.max(windowMs * 2, 60_000));
    try {
      const outcome = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? snap.data() || {} : {};
        const windowStart = typeof data.windowStartMs === 'number' ? data.windowStartMs : 0;
        const count = typeof data.count === 'number' ? data.count : 0;

        if (!windowStart || now - windowStart >= windowMs) {
          tx.set(ref, { windowStartMs: now, count: 1, updatedAt: new Date(now).toISOString(), expiresAt });
          return { allowed: true, windowStartMs: now, count: 1 };
        }
        if (count >= maxRequests) {
          return { allowed: false, windowStartMs: windowStart, count };
        }
        tx.update(ref, { count: count + 1, updatedAt: new Date(now).toISOString(), expiresAt });
        return { allowed: true, windowStartMs: windowStart, count: count + 1 };
      });

      pruneExpiredBuckets(memoryFallbackBuckets, now, windowMs);
      memoryFallbackBuckets.set(safeKey, {
        windowStartMs: outcome.windowStartMs,
        count: outcome.count,
      });
      return outcome.allowed;
    } catch (err) {
      console.warn('[CAMBLU-API] Falha ao consultar rate limit no Firestore; usando cota em memória', {
        bucketKey: safeKey,
        failClosed: Boolean(options?.failClosed),
        message: (err as Error)?.message,
      });
      if (options?.failClosed) {
        return false;
      }
      return checkMemoryFallbackBucket(memoryFallbackBuckets, safeKey, maxRequests, windowMs, now);
    }
  };
}

export async function getPinLockStatus(
  db: Firestore,
  lockKey: string,
): Promise<{ locked: boolean; retryMinutes: number }> {
  try {
    const snap = await db.collection('rateLimits').doc(lockKey).get();
    if (!snap.exists) return { locked: false, retryMinutes: 0 };
    const lockedUntilMs = Number(snap.data()?.lockedUntilMs || 0);
    if (lockedUntilMs > Date.now()) {
      const retryMinutes = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 60_000));
      return { locked: true, retryMinutes };
    }
    return { locked: false, retryMinutes: 0 };
  } catch {
    return { locked: false, retryMinutes: 0 };
  }
}

export async function recordPinFailure(
  db: Firestore,
  lockKey: string,
  maxAttempts = 5,
  lockMs = 15 * 60 * 1000,
): Promise<void> {
  const ref = db.collection('rateLimits').doc(lockKey);
  const now = Date.now();
  await db
    .runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() || {} : {};
      const lockedUntilMs = Number(data.lockedUntilMs || 0);
      const prevAttempts = lockedUntilMs > 0 && now > lockedUntilMs ? 0 : Number(data.attempts || 0);
      const nextAttempts = prevAttempts + 1;
      const nextLockedUntil = nextAttempts >= maxAttempts ? now + lockMs : 0;
      tx.set(ref, {
        attempts: nextAttempts,
        lockedUntilMs: nextLockedUntil,
        updatedAt: new Date(now).toISOString(),
        expiresAt: Timestamp.fromMillis(now + Math.max(lockMs * 2, 60 * 60 * 1000)),
      });
    })
    .catch(() => undefined);
}

export async function clearPinFailures(db: Firestore, lockKey: string): Promise<void> {
  await db
    .collection('rateLimits')
    .doc(lockKey)
    .delete()
    .catch(() => undefined);
}
