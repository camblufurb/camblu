import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { defineSecret } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import Stripe from 'stripe';
import {
  DEFAULT_NOREPLY_FROM,
  sendTransactionalEmail,
  sendTransactionalEmailBestEffort,
  type SendTransactionalEmailParams,
} from './emailService';
import {
  addMonthsClamped,
  aggregateShopItemQuantities,
  createMulherUnlockToken,
  generateEventCertificateCode,
  generateHighEntropyTicketQrCode,
  hashPinScryptServer,
  installAsyncErrorWrapper,
  isAllowedCorsOrigin,
  isValidCpfServer,
  isValidEmailStrict,
  maskCpfServer,
  sanitizeHeaderString,
  verifyMulherUnlockToken,
  verifyPinHashServer,
} from './securityHelpers.js';
import {
  CLUB_PRICE_MAP,
  computeEventPricing,
  computeShopPricing,
  getMembershipTierCode,
  MEMBERSHIP_TIER_NAME_MAP,
  resolveServerCheckoutMembershipPrice,
  type MembershipCycle,
  type MembershipTier,
} from './pricing.js';
import { loadServerClubConfig } from './clubConfig.js';
import {
  normalizeServerEnergyPackConfig,
  resolveServerEnergyPackItem,
  SERVER_ENERGY_PACK_PRODUCT_ID,
  type IncomingEnergyPackMeta,
  type ServerEnergyPackConfig,
} from './energyPack.js';
import { generateEnergyCanTextureWithNanoBanana } from './energyTextureGenerator.js';
import {
  verifyClubComparisonWithGemini,
  type ComparisonRowInput,
  type PlanSummaryForComparison,
} from './clubComparisonVerifier.js';
import { fetchCambluGoogleCalendarEvents } from './googleCalendar.js';
import {
  buildEventSeoMeta,
  buildProductSeoMeta,
  escapeHtml,
  injectSeoIntoHtml,
  normalizePathname,
  PUBLIC_ROUTE_SEO_LIST,
  resolveStaticRouteSeo,
  type SeoMetaPayload,
} from './seo.js';
import {
  categorizeTransparencyEntriesWithGemini,
  GEMINI_CATEGORIZER_MODEL,
  type CategorizableTransparencyEntry,
  type TransparencyEntryDirection,
} from './transparencyCategorizer.js';
import { runTransparencyMonthAudit } from './transparencyAuditor.js';
import {
  generateProductImagesWithNanoBanana,
  type InlineImagePayload,
  type ProductAiShotRequest,
} from './productImageGenerator.js';
import { generateProductDescriptionWithFlashLite } from './productDescriptionGenerator.js';
import {
  createGovernanceRouter,
  listCambluMulherNotificationEmails,
  PRIMARY_ADMIN_EMAIL,
  resolveAdminAccess,
  type AdminAccessResolution,
} from './governance.js';
import { createProfileRouter } from './profileRoutes.js';
import { createMinutesRouter } from './minutesRoutes.js';
import { createCatalogStorageRouter } from './catalogStorage.js';
import { listAiReferenceFiles, loadAiReferenceInlinePayload } from './aiRefStorage.js';
import {
  isEnrollmentVerifiedActive,
  verifyEnrollmentSummaryWithFlashLite,
} from './enrollmentVerifier.js';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  buildServerPublicDiaryEntry,
  countAttachmentsInEvents,
  formatProtocolNumber,
  generateAccessKeyServer,
  hashAccessKeyServer,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_EVENT,
  MAX_TOTAL_ATTACHMENTS_PER_DEMAND,
  normalizeAccessKey,
  normalizeProtocolNumber,
  normalizeStoredDemand,
  redactServerText,
  sanitizeAttachmentFileName,
  sanitizeDemandForClient,
  VALID_DEMAND_STATUSES,
  VALID_DEMAND_TOPICS,
  verifyAccessKeyServer,
  verifyFileMagicBytes,
  type ServerDemandAttachment,
  type ServerDemandDoc,
  type ServerDemandEvent,
  type ServerPublicDiaryEvent,
  type ServerDemandStatus,
  type ServerDemandTopic,
} from './demands.js';
import { callGeminiGenerateContent, type GeminiAuthInput } from './geminiClient.js';

initializeApp();
const db = getFirestore();
const authAdmin = getAuth();
const storageAdmin = getStorage();
const STORAGE_BUCKET = process.env.STORAGE_BUCKET || 'camblu.firebasestorage.app';

const ADMIN_EMAIL = PRIMARY_ADMIN_EMAIL;
const SITE_ORIGIN = process.env.SITE_ORIGIN || 'https://camblu.org';
const ALLOWED_PUBLIC_ORIGINS = new Set([
  'https://camblu.org',
  'https://www.camblu.org',
  'https://camblu.web.app',
  'https://camblu.firebaseapp.com',
]);

function resolveSiteOrigin(req: { headers: Record<string, string | string[] | undefined> }): string {
  const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedHost) {
    const candidate = `https://${forwardedHost}`;
    if (ALLOWED_PUBLIC_ORIGINS.has(candidate)) {
      return SITE_ORIGIN;
    }
  }
  return SITE_ORIGIN;
}

const stripeRestrictedKey = defineSecret('STRIPE_RESTRICTED_KEY');
const stripeWebhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const smtpPass = defineSecret('SMTP_PASS');
const resendApiKey = defineSecret('RESEND_API_KEY');

let cachedStripe: Stripe | null = null;
function getStripeClient(): Stripe {
  if (!cachedStripe) {
    cachedStripe = new Stripe(stripeRestrictedKey.value());
  }
  return cachedStripe;
}

function getClientIp(req: Request): string {
  const raw = req.ip || 'unknown';
  return raw.replace(/[^a-zA-Z0-9.:_-]/g, '_').slice(0, 64) || 'unknown';
}

/**
 * Aplica controle de taxa (rate limit) por janela deslizante em Firestore (`rateLimits/{bucketKey}`).
 * Inclui `expiresAt` para limpeza automática via política TTL do Firestore e suporta modo fail-closed em rotas sensíveis.
 */
async function enforceRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number,
  options?: { failClosed?: boolean },
): Promise<boolean> {
  const safeKey = bucketKey.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140);
  const ref = db.collection('rateLimits').doc(safeKey);
  const now = Date.now();
  const expiresAt = Timestamp.fromMillis(now + Math.max(windowMs * 2, 60_000));
  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() || {} : {};
      const windowStart = typeof data.windowStartMs === 'number' ? data.windowStartMs : 0;
      const count = typeof data.count === 'number' ? data.count : 0;

      if (!windowStart || now - windowStart >= windowMs) {
        tx.set(ref, { windowStartMs: now, count: 1, updatedAt: new Date(now).toISOString(), expiresAt });
        return true;
      }
      if (count >= maxRequests) {
        return false;
      }
      tx.update(ref, { count: count + 1, updatedAt: new Date(now).toISOString(), expiresAt });
      return true;
    });
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao consultar rate limit', {
      bucketKey: safeKey,
      failClosed: Boolean(options?.failClosed),
      message: (err as Error)?.message,
    });
    return !options?.failClosed;
  }
}

let cachedMulherSigningKey: string | null = null;
/**
 * Recupera (ou inicializa na primeira execução) a chave HMAC usada nos tokens de sessão do CAMBLU Mulher.
 */
async function getMulherSigningKeyHex(): Promise<string> {
  if (cachedMulherSigningKey) return cachedMulherSigningKey;
  const ref = db.collection('systemSecrets').doc('mulherTokenSigningKey');
  const snap = await ref.get();
  const existing = snap.exists ? snap.data()?.keyHex : null;
  if (typeof existing === 'string' && existing.length >= 32) {
    cachedMulherSigningKey = existing;
    return existing;
  }
  const created = randomBytes(32).toString('hex');
  await ref.set({ keyHex: created, createdAt: new Date().toISOString() }, { merge: true });
  cachedMulherSigningKey = created;
  return created;
}

async function getPinLockStatus(lockKey: string): Promise<{ locked: boolean; retryMinutes: number }> {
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

async function recordPinFailure(lockKey: string, maxAttempts = 5, lockMs = 15 * 60 * 1000): Promise<void> {
  const ref = db.collection('rateLimits').doc(lockKey);
  const now = Date.now();
  await db.runTransaction(async (tx) => {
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
    });
  }).catch(() => undefined);
}

async function clearPinFailures(lockKey: string): Promise<void> {
  await db.collection('rateLimits').doc(lockKey).delete().catch(() => undefined);
}

function digitsOnly(v: string): string {
  return String(v || '').replace(/\D+/g, '');
}

/**
 * Verifica se a assinatura do Clube CAMBLU do usuário está ativa e dentro da data de validade.
 */
function isMembershipCurrentlyValid(userData: {
  membershipActive?: boolean;
  membershipValidUntil?: string | null;
}): boolean {
  const validUntil = userData.membershipValidUntil || null;
  return Boolean(
    userData.membershipActive && (!validUntil || new Date(validUntil).getTime() > Date.now()),
  );
}

function isSafeEnrollmentPdfUrl(url: unknown, uid: string): string | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 1500) return undefined;
  const encodedUid = encodeURIComponent(uid);
  const expectedPrefix = `https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/enrollment-summaries%2F${encodedUid}%2F`;
  return trimmed.startsWith(expectedPrefix) ? trimmed : undefined;
}

/**
 * Valida o cabeçalho `Authorization: Bearer <idToken>` via Firebase Admin Auth.
 */
async function verifyBearerToken(req: Request): Promise<DecodedIdToken | null> {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  if (!token) return null;
  try {
    return await authAdmin.verifyIdToken(token, true);
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao verificar token Bearer', {
      origin: 'functions -> verifyBearerToken',
      path: req.path,
      code: (err as { code?: string })?.code,
      message: (err as Error)?.message,
    });
    return null;
  }
}

function extractSubscriptionId(sub: string | Stripe.Subscription | null | undefined): string | null {
  if (!sub) return null;
  if (typeof sub === 'string') return sub.trim() || null;
  return typeof sub.id === 'string' ? sub.id.trim() || null : null;
}

/**
 * Calcula a data de expiração (ISO 8601) do ciclo do Clube usando o fim do período do Stripe
 * ou, na ausência deste, avançando 1 ou 6 meses sem estouro de dia do mês.
 */
function resolveMembershipPeriodEndIso(endUnixSeconds: number | null | undefined, cycle: MembershipCycle): string {
  if (typeof endUnixSeconds === 'number' && Number.isFinite(endUnixSeconds) && endUnixSeconds > 0) {
    return new Date(endUnixSeconds * 1000).toISOString();
  }
  const months = cycle === 'mensal' ? 1 : 6;
  return addMonthsClamped(new Date(), months).toISOString();
}

const app = installAsyncErrorWrapper(express());
app.set('trust proxy', 1);
app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedCorsOrigin(origin, ALLOWED_PUBLIC_ORIGINS)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
  }),
);
app.use((req: Request, res: Response, next) => {
  const startedAt = Date.now();
  console.info(`[CAMBLU-API] -> ${req.method} ${req.path}`);
  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    const logFn = res.statusCode >= 500 ? console.error : res.statusCode >= 400 ? console.warn : console.info;
    logFn(`[CAMBLU-API] <- ${req.method} ${req.path} status=${res.statusCode} (${durationMs}ms)`);
  });
  next();
});

/**
 * Webhook assinado do Stripe (`POST /api/stripe/webhook`).
 * Deve ser registrado ANTES de `express.json()` para preservar `req.rawBody` na verificação criptográfica.
 * Processa de forma idempotente:
 * - `checkout.session.completed` / `async_payment_succeeded`: emissão de ingressos, pedidos da Lojinha e ativação do Clube;
 * - `invoice.paid` / `invoice.payment_succeeded`: renovação da validade de assinaturas recorrentes;
 * - `invoice.payment_failed`: registro de falha na cobrança recorrente;
 * - `customer.subscription.deleted`: revogação imediata da assinatura do Clube.
 */
app.post('/api/stripe/webhook', async (req: Request & { rawBody?: Buffer }, res: Response) => {
  const sig = req.headers['stripe-signature'];
  if (!sig || !req.rawBody) {
    console.warn('[CAMBLU-API] Webhook Stripe sem assinatura ou rawBody', {
      origin: 'functions -> /api/stripe/webhook',
      hasSig: Boolean(sig),
      hasRawBody: Boolean(req.rawBody),
    });
    res.status(400).send('Missing Stripe signature or raw body');
    return;
  }

  let event: Stripe.Event;
  try {
    const stripe = getStripeClient();
    event = stripe.webhooks.constructEvent(req.rawBody, sig, stripeWebhookSecret.value());
  } catch (err) {
    console.error('[CAMBLU-API] Erro ao validar assinatura webhook Stripe', {
      origin: 'functions -> /api/stripe/webhook -> constructEvent',
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
    });
    res.status(400).send(`Webhook verification failed: ${(err as Error).message}`);
    return;
  }

  try {
    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.payment_status !== 'paid') {
        res.json({ received: true, pending: true });
        return;
      }

      const meta = session.metadata || {};
      const kind = meta.kind;
      const uid = meta.uid;

      if (kind === 'event_ticket' && uid && meta.eventId && meta.lotId) {
        const ticketId = `tkt-${session.id.slice(-14)}`;
        const ticketRef = db.collection('tickets').doc(ticketId);
        let fulfillmentIssue: string | null = null;
        await db.runTransaction(async (tx) => {
          const existing = await tx.get(ticketRef);
          if (existing.exists) return;
          const evSnap = await tx.get(db.collection('events').doc(meta.eventId));
          const userSnap = await tx.get(db.collection('users').doc(uid));
          if (!evSnap.exists || !userSnap.exists) {
            fulfillmentIssue = !evSnap.exists ? 'event_not_found' : 'user_not_found';
            return;
          }

          const evData = evSnap.data()!;
          const userData = userSnap.data()!;
          const lots = (evData.lots || []) as Array<{
            id: string;
            name: string;
            totalQuantity?: number;
            soldQuantity: number;
            qrDefinitions: Array<{
              id: string;
              label: string;
              dateTime: string;
              certificateHours: number;
            }>;
          }>;
          const lot = lots.find((l) => l.id === meta.lotId);
          if (!lot) {
            fulfillmentIssue = 'lot_not_found';
            return;
          }

          const currentSold = Number(lot.soldQuantity || 0);
          const totalCap = Number(lot.totalQuantity || 0);
          const overallocated = totalCap > 0 && currentSold >= totalCap;
          if (overallocated) {
            fulfillmentIssue = 'lot_overallocated';
          }

          const updatedLots = lots.map((l) =>
            l.id === meta.lotId ? { ...l, soldQuantity: currentSold + 1 } : l,
          );
          const qrInstances = (lot.qrDefinitions || []).map((q, idx) => ({
            qrCode: generateHighEntropyTicketQrCode(evData.slug, idx),
            definitionId: q.id,
            label: q.label,
            dateTime: q.dateTime,
            certificateHours: q.certificateHours,
            checkedInAt: null,
          }));
          tx.update(evSnap.ref, { lots: updatedLots });
          tx.set(ticketRef, {
            id: ticketId,
            eventId: evSnap.id,
            eventSlug: evData.slug,
            eventTitle: evData.title,
            lotId: lot.id,
            lotName: lot.name,
            ownerUid: uid,
            ownerName: userData.name || '',
            ownerCpf: userData.cpf || '',
            ownerEmail: userData.email || '',
            paidCents: session.amount_total || 0,
            discountReason: meta.discountReason || '',
            status: 'valid',
            ...(overallocated ? { overallocated: true } : {}),
            purchasedAt: new Date().toISOString(),
            transferHistory: [],
            qrInstances,
            qrCodes: qrInstances.map((q) => q.qrCode),
          });
        });

        if (fulfillmentIssue) {
          console.error('[CAMBLU-CRITICAL] Alerta de cumprimento de ingresso pago no webhook', {
            sessionId: session.id,
            uid,
            eventId: meta.eventId,
            lotId: meta.lotId,
            issue: fulfillmentIssue,
          });
          await db.collection('fulfillmentAlerts').doc(session.id).set({
            kind: 'event_ticket',
            issue: fulfillmentIssue,
            uid,
            eventId: meta.eventId,
            lotId: meta.lotId,
            amountTotal: session.amount_total || 0,
            resolved: false,
            createdAt: new Date().toISOString(),
          });
        }
      }

      if (kind === 'shop_order' && uid && (meta.draftId || meta.itemsJson)) {
        const orderId = `ord-${session.id.slice(-14)}`;
        const orderRef = db.collection('orders').doc(orderId);
        let items: Array<{
          productId: string;
          productName: string;
          size: string;
          colorName?: string;
          quantity: number;
          unitPriceCents: number;
          extraOptionSelected?: boolean;
          extraOptionLabel?: string;
          extraOptionDays?: number;
          extraOptionPriceCents?: number;
        }> = [];
        let subtotalCents = Number(meta.subtotalCents || 0);
        let discountCents = Number(meta.discountCents || 0);
        let draftRef: FirebaseFirestore.DocumentReference | null = null;

        if (meta.draftId) {
          draftRef = db.collection('checkoutDrafts').doc(meta.draftId);
          const draftSnap = await draftRef.get();
          if (draftSnap.exists) {
            const draftData = draftSnap.data() || {};
            if (Array.isArray(draftData.items)) {
              items = draftData.items as typeof items;
            }
            if (typeof draftData.subtotalCents === 'number') subtotalCents = draftData.subtotalCents;
            if (typeof draftData.discountCents === 'number') discountCents = draftData.discountCents;
          }
        }
        if (items.length === 0 && meta.itemsJson) {
          items = JSON.parse(meta.itemsJson) as typeof items;
        }

        const stockShortages: Array<{ productId: string; size: string; deficit: number }> = [];
        const stockTrackedItems = items.filter((entry) => entry.productId !== SERVER_ENERGY_PACK_PRODUCT_ID);
        const aggregatedItems = aggregateShopItemQuantities(stockTrackedItems);
        const uniqueProductIds = Array.from(new Set(aggregatedItems.map((entry) => entry.productId)));

        await db.runTransaction(async (tx) => {
          // O Firestore exige todas as leituras antes de qualquer escrita dentro da transação
          const [existing, userSnap, ...productSnaps] = await Promise.all([
            tx.get(orderRef),
            tx.get(db.collection('users').doc(uid)),
            ...uniqueProductIds.map((pid) => tx.get(db.collection('products').doc(pid))),
          ]);
          if (existing.exists) return;
          const userData = userSnap.data() || {};

          const productMap = new Map<string, FirebaseFirestore.DocumentSnapshot>();
          uniqueProductIds.forEach((pid, idx) => {
            productMap.set(pid, productSnaps[idx]);
          });

          const decrementsByProduct = new Map<string, Map<string, number>>();
          for (const agg of aggregatedItems) {
            let sizeMap = decrementsByProduct.get(agg.productId);
            if (!sizeMap) {
              sizeMap = new Map<string, number>();
              decrementsByProduct.set(agg.productId, sizeMap);
            }
            sizeMap.set(agg.size, (sizeMap.get(agg.size) || 0) + agg.quantity);
          }

          for (const [productId, sizeMap] of decrementsByProduct.entries()) {
            const pSnap = productMap.get(productId);
            if (!pSnap || !pSnap.exists) {
              for (const [size, qty] of sizeMap.entries()) {
                stockShortages.push({ productId, size, deficit: qty });
              }
              continue;
            }
            const sizes = (pSnap.data()!.sizes || []) as Array<{ size: string; stock: number }>;
            const nextSizes = sizes.map((s) => {
              const decrement = sizeMap.get(s.size) || 0;
              if (decrement <= 0) return s;
              const remaining = s.stock - decrement;
              if (remaining < 0) {
                stockShortages.push({
                  productId,
                  size: s.size,
                  deficit: Math.abs(remaining),
                });
              }
              return { ...s, stock: Math.max(0, remaining) };
            });
            tx.update(pSnap.ref, { sizes: nextSizes });
          }

          const colorNotes = items
            .filter((i) => typeof i.colorName === 'string' && i.colorName.trim())
            .map((i) => `${i.productName} (${i.size}): ${i.colorName!.trim()}`)
            .join(' | ');

          tx.set(orderRef, {
            id: orderId,
            buyerUid: uid,
            buyerName: userData.name || '',
            buyerEmail: userData.email || '',
            buyerPhone: userData.phone || '',
            items,
            subtotalCents,
            discountCents,
            totalCents: session.amount_total || 0,
            paymentMethod: session.payment_method_types?.includes('pix') ? 'stripe_pix' : 'stripe_card',
            paymentStatus: 'paid',
            delivered: false,
            ...(colorNotes ? { notes: colorNotes } : {}),
            ...(stockShortages.length > 0 ? { stockShortages } : {}),
            createdAt: new Date().toISOString(),
          });

          if (draftRef) {
            tx.set(
              draftRef,
              { status: 'completed', orderId, completedAt: new Date().toISOString() },
              { merge: true },
            );
          }
        });

        if (stockShortages.length > 0) {
          console.error('[CAMBLU-CRITICAL] Compra da Lojinha concluída com déficit de estoque no webhook', {
            sessionId: session.id,
            orderId,
            uid,
            stockShortages,
          });
          await db.collection('fulfillmentAlerts').doc(session.id).set({
            kind: 'shop_order',
            issue: 'stock_shortage',
            orderId,
            uid,
            stockShortages,
            resolved: false,
            createdAt: new Date().toISOString(),
          });
        }
      }

      if (kind === 'club_membership' && uid && meta.tier && meta.cycle) {
        const cycle = meta.cycle as MembershipCycle;
        const nowIso = new Date().toISOString();
        const newSubId = extractSubscriptionId(session.subscription as string | Stripe.Subscription | null);
        const stripeCustomerId = typeof session.customer === 'string' ? session.customer : null;

        let stripePeriodEndSec: number | null = null;
        if (newSubId) {
          try {
            const subObj = await getStripeClient().subscriptions.retrieve(newSubId);
            stripePeriodEndSec = subObj.current_period_end;
          } catch {
            // fallback para addMonthsClamped
          }
        }

        const userRef = db.collection('users').doc(uid);
        const existingUserSnap = await userRef.get();
        const prevSubId =
          typeof existingUserSnap.data()?.stripeSubscriptionId === 'string'
            ? existingUserSnap.data()!.stripeSubscriptionId.trim()
            : '';

        if (prevSubId && prevSubId !== newSubId) {
          await getStripeClient()
            .subscriptions.cancel(prevSubId)
            .catch((cancelErr) => {
              console.warn('[CAMBLU-API] Falha não-crítica ao cancelar assinatura Stripe anterior do usuário', {
                uid,
                prevSubId,
                message: (cancelErr as Error)?.message,
              });
            });
        }

        const metaPriceCents = Number(meta.priceCents);
        const resolvedPaidPriceCents =
          Number.isFinite(metaPriceCents) && metaPriceCents >= 50
            ? Math.round(metaPriceCents)
            : typeof session.amount_total === 'number' && session.amount_total >= 50
              ? Math.round(session.amount_total)
              : null;

        const existingUserData = existingUserSnap.exists ? existingUserSnap.data() : undefined;
        const serverClubConfig = await loadServerClubConfig(db);
        const currentTierBenefits =
          serverClubConfig.plans[meta.tier as keyof typeof serverClubConfig.plans]?.benefitsConfig;
        const keepExistingBenefits =
          existingUserData?.membershipActive === true &&
          existingUserData?.membershipTier === meta.tier &&
          existingUserData?.membershipBenefitsConfig;
        const resolvedBenefitsSnapshot = keepExistingBenefits
          ? existingUserData.membershipBenefitsConfig
          : currentTierBenefits;

        await userRef.set(
          {
            membershipTier: meta.tier,
            membershipCycle: cycle,
            ...(resolvedPaidPriceCents !== null ? { membershipPriceCents: resolvedPaidPriceCents } : {}),
            ...(resolvedBenefitsSnapshot ? { membershipBenefitsConfig: resolvedBenefitsSnapshot } : {}),
            membershipActive: true,
            membershipSubscribedAt: nowIso,
            membershipValidUntil: resolveMembershipPeriodEndIso(stripePeriodEndSec, cycle),
            stripeCustomerId,
            stripeSubscriptionId: newSubId,
            lastPaymentFailedAt: FieldValue.delete(),
            updatedAt: nowIso,
          },
          { merge: true },
        );
      }
    }

    if (event.type === 'invoice.paid' || event.type === 'invoice.payment_succeeded') {
      const invoice = event.data.object as Stripe.Invoice;
      const subId = extractSubscriptionId(invoice.subscription);
      if (subId) {
        const snap = await db
          .collection('users')
          .where('stripeSubscriptionId', '==', subId)
          .limit(1)
          .get();
        if (!snap.empty) {
          const userDoc = snap.docs[0];
          const uData = userDoc.data();
          const linePeriodEnd = invoice.lines?.data?.[0]?.period?.end;
          let periodEndSec = typeof linePeriodEnd === 'number' ? linePeriodEnd : undefined;
          if (!periodEndSec) {
            const subObj = await getStripeClient().subscriptions.retrieve(subId).catch(() => null);
            periodEndSec = subObj?.current_period_end;
          }
          const nextValidUntil = resolveMembershipPeriodEndIso(
            periodEndSec,
            (uData.membershipCycle || 'mensal') as MembershipCycle,
          );
          await userDoc.ref.update({
            membershipActive: true,
            membershipValidUntil: nextValidUntil,
            lastPaymentFailedAt: FieldValue.delete(),
            updatedAt: new Date().toISOString(),
          });
        }
      }
    }

    if (event.type === 'invoice.payment_failed') {
      const invoice = event.data.object as Stripe.Invoice;
      const subId = extractSubscriptionId(invoice.subscription);
      if (subId) {
        const snap = await db
          .collection('users')
          .where('stripeSubscriptionId', '==', subId)
          .limit(1)
          .get();
        if (!snap.empty) {
          console.warn('[CAMBLU-API] Falha de cobrança recorrente no Clube CAMBLU', {
            uid: snap.docs[0].id,
            subId,
            attemptCount: invoice.attempt_count,
          });
          await snap.docs[0].ref.update({
            lastPaymentFailedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
        }
      }
    }

    if (event.type === 'customer.subscription.deleted') {
      const sub = event.data.object as Stripe.Subscription;
      const snap = await db
        .collection('users')
        .where('stripeSubscriptionId', '==', sub.id)
        .limit(1)
        .get();
      if (!snap.empty) {
        await snap.docs[0].ref.update({
          membershipActive: false,
          membershipTier: 'none',
          membershipCycle: null,
          membershipPriceCents: null,
          membershipBenefitsConfig: null,
          membershipValidUntil: null,
          stripeSubscriptionId: null,
          updatedAt: new Date().toISOString(),
        });
      }
    }

    res.json({ received: true });
  } catch (err) {
    console.error('[CAMBLU-API] Erro ao processar webhook Stripe', {
      eventType: event.type,
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Falha interna ao processar evento de pagamento.' });
  }
});

const jsonSmall = express.json({ limit: '512kb' });
const jsonMedium = express.json({ limit: '2mb' });
const jsonLarge = express.json({ limit: '16mb' });
app.use((req, res, next) => {
  if (req.path === '/api/stripe/webhook') {
    next();
    return;
  }
  if (
    req.path === '/api/shop/generate-images' ||
    req.path === '/api/shop/generate-description' ||
    req.path === '/api/shop/energy-pack/generate-can-texture' ||
    /^\/api\/demands\/[^/]+\/attachments$/.test(req.path)
  ) {
    jsonLarge(req, res, next);
    return;
  }
  if (req.path.startsWith('/api/transparency/') || req.path.startsWith('/api/minutes/')) {
    jsonMedium(req, res, next);
    return;
  }
  jsonSmall(req, res, next);
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'camblu-api' });
});

/**
 * Lê o feed iCalendar público do Google Agenda oficial do CAMBLU (`camblufurb@gmail.com`)
 * e devolve os próximos compromissos já normalizados em JSON (com cache de 5 min no servidor).
 */
app.get('/api/calendar/google-events', async (_req, res) => {
  try {
    const events = await fetchCambluGoogleCalendarEvents();
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=300');
    res.json({ ok: true, events });
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao consultar Google Agenda público', {
      origin: 'functions -> /api/calendar/google-events',
      message: (err as Error)?.message,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(502).json({ ok: false, events: [], error: 'Não foi possível sincronizar o Google Agenda agora.' });
  }
});

function getServerGeminiAuth(): GeminiAuthInput {
  return {
    mode: 'vertex-adc',
    projectId: process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'camblu',
  };
}

app.use(
  '/api',
  createGovernanceRouter({
    db,
    authAdmin,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
  }),
);
app.use('/api', createProfileRouter({ db, verifyBearerToken, enforceRateLimit, isSafeEnrollmentPdfUrl }));
app.use(
  '/api',
  createCatalogStorageRouter({
    db,
    storageAdmin,
    storageBucket: STORAGE_BUCKET,
    verifyBearerToken,
    enforceRateLimit,
  }),
);

app.use(
  '/api',
  createMinutesRouter({
    db,
    authAdmin,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
    sendNotificationEmail: (params) => sendDemandEmail(params),
    resolveSiteOrigin,
    downloadStorageFile: async (storagePath: string) => {
      try {
        const bucket = storageAdmin.bucket(STORAGE_BUCKET);
        const [bytes] = await bucket.file(storagePath).download();
        return bytes;
      } catch (err) {
        const code = (err as { code?: number | string })?.code;
        if (code === 404 || code === '404') return null;
        throw err;
      }
    },
  }),
);

app.post('/api/transparency/categorize', async (req, res) => {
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
          ...(typeof data.spreadsheetId === 'string' && data.spreadsheetId ? { spreadsheetId: data.spreadsheetId } : {}),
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
      const ops: Array<{ type: 'set'; id: string; data: Record<string, unknown> } | { type: 'delete'; id: string }> = [];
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
      if (body.meta?.spreadsheetUrl) publicPatch.spreadsheetUrl = body.meta.spreadsheetUrl;
      if (Array.isArray(body.meta?.previousSpreadsheetUrls) && body.meta.previousSpreadsheetUrls.length > 0) {
        publicPatch.previousSpreadsheetUrls = body.meta.previousSpreadsheetUrls
          .map((u) => sanitizeHeaderString(u, 300))
          .filter(Boolean);
      }
      if (body.meta?.lastSyncedAt) publicPatch.lastSyncedAt = body.meta.lastSyncedAt;
      if (body.meta?.driveMinutesUrl) publicPatch.driveMinutesUrl = body.meta.driveMinutesUrl;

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
      error: (err as Error)?.message || 'Falha ao categorizar transparência com Gemini.',
    });
  }
});

function extractGoogleSpreadsheetIdSafe(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const match = rawUrl.trim().match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

function foldSheetTabName(v: string): string {
  return v
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

async function fetchGoogleSheetCsvsFromServer(
  spreadsheetUrl: string,
  monthSheet: string,
): Promise<{ overviewCsv?: string; monthCsv?: string }> {
  const spreadsheetId = extractGoogleSpreadsheetIdSafe(spreadsheetUrl);
  if (!spreadsheetId) return {};
  const base = `https://docs.google.com/spreadsheets/d/${spreadsheetId}`;
  const htmlResp = await fetch(`${base}/htmlview`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!htmlResp.ok) return {};
  const html = await htmlResp.text();
  const tabs: Array<{ name: string; gid: string }> = [];
  const regex = /items\.push\(\{name:\s*"([^"]+)"[^}]*gid:\s*"([0-9]+)"/g;
  let match = regex.exec(html);
  while (match) {
    tabs.push({ name: match[1], gid: match[2] });
    match = regex.exec(html);
  }
  const overviewTab = tabs.find((t) => foldSheetTabName(t.name) === 'overview');
  const targetTab = tabs.find((t) => foldSheetTabName(t.name) === foldSheetTabName(monthSheet));

  const [overviewCsv, monthCsv] = await Promise.all([
    overviewTab
      ? fetch(`${base}/export?format=csv&gid=${encodeURIComponent(overviewTab.gid)}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(10_000),
        })
          .then((r) => (r.ok ? r.text() : undefined))
          .catch(() => undefined)
      : Promise.resolve(undefined),
    targetTab
      ? fetch(`${base}/export?format=csv&gid=${encodeURIComponent(targetTab.gid)}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(10_000),
        })
          .then((r) => (r.ok ? r.text() : undefined))
          .catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  return { overviewCsv, monthCsv };
}

app.post('/api/transparency/audit-month', async (req, res) => {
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
      error: (err as Error)?.message || 'Falha ao conferir planilha e cálculos com Gemini.',
    });
  }
});

function isAllowedProductStorageUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= 1500 &&
    trimmed.startsWith('https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/')
  );
}

async function resolveInlineProductImages(
  productImages?: InlineImagePayload[],
  productImageUrls?: string[],
): Promise<InlineImagePayload[]> {
  const inlineProducts: InlineImagePayload[] = Array.isArray(productImages)
    ? productImages.slice(0, 4)
    : [];

  if (inlineProducts.length < 4 && Array.isArray(productImageUrls)) {
    const remainingSlots = 4 - inlineProducts.length;
    const safeUrls = productImageUrls.filter(isAllowedProductStorageUrl).slice(0, remainingSlots);
    for (const url of safeUrls) {
      const imgResp = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!imgResp.ok) continue;
      const ct = (imgResp.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(ct)) continue;
      const buf = Buffer.from(await imgResp.arrayBuffer());
      if (buf.length > 0 && buf.length <= 5_000_000) {
        inlineProducts.push({ mimeType: ct, data: buf.toString('base64') });
      }
    }
  }

  return inlineProducts;
}

app.get('/api/shop/hero-ranking', async (_req, res) => {
  try {
    const productsSnap = await db.collection('products').where('active', '==', true).get();
    const activeProducts = productsSnap.docs.map((d) => ({
      id: d.id,
      name: String(d.data().name || ''),
      createdAt: typeof d.data().createdAt === 'string' ? d.data().createdAt : '',
    }));

    if (activeProducts.length <= 1) {
      res.json({ productIds: activeProducts.map((p) => p.id) });
      return;
    }

    const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const ordersSnap = await db.collection('orders').where('createdAt', '>=', cutoffIso).get();
    const sales = new Map<string, number>();
    for (const p of activeProducts) sales.set(p.id, 0);

    for (const docSnap of ordersSnap.docs) {
      const o = docSnap.data();
      if (o.paymentStatus === 'pending') continue;
      const items = Array.isArray(o.items) ? o.items : [];
      for (const item of items) {
        const pid = String(item?.productId || '');
        if (sales.has(pid)) {
          sales.set(pid, (sales.get(pid) || 0) + Number(item?.quantity || 0));
        }
      }
    }

    const sortedByNewest = [...activeProducts].sort((a, b) => {
      const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
      return bMs - aMs;
    });
    const newest = sortedByNewest[0];
    const remaining = activeProducts.filter((p) => p.id !== newest.id);
    const bySalesDesc = [...remaining].sort((a, b) => {
      const diff = (sales.get(b.id) || 0) - (sales.get(a.id) || 0);
      return diff !== 0 ? diff : a.name.localeCompare(b.name, 'pt-BR');
    });

    const picked: string[] = [newest.id];
    if (bySalesDesc[0]) picked.push(bySalesDesc[0].id);
    if (bySalesDesc[1]) picked.push(bySalesDesc[1].id);

    const pickedSet = new Set(picked);
    const remainingForLeast = remaining.filter((p) => !pickedSet.has(p.id));
    if (remainingForLeast.length > 0) {
      const bySalesAsc = [...remainingForLeast].sort((a, b) => {
        const diff = (sales.get(a.id) || 0) - (sales.get(b.id) || 0);
        return diff !== 0 ? diff : a.name.localeCompare(b.name, 'pt-BR');
      });
      picked.push(bySalesAsc[0].id);
    }

    res.set('Cache-Control', 'public, max-age=120');
    res.json({ productIds: picked.slice(0, 4) });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/shop/hero-ranking', {
      origin: 'functions -> /api/shop/hero-ranking',
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Não foi possível calcular o ranking da Lojinha.' });
  }
});

app.get('/api/shop/ai-refs', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autorizada pode listar as referências de IA.' });
    return;
  }
  try {
    const refs = await listAiReferenceFiles(storageAdmin, STORAGE_BUCKET);
    res.json({ ok: true, refs });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em GET /api/shop/ai-refs', {
      origin: 'functions -> /api/shop/ai-refs',
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Não foi possível listar as fotos de referência do campus no Storage.' });
  }
});

app.post('/api/shop/generate-images', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autorizada pode gerar imagens de produtos com IA.' });
    return;
  }

  const allowed = await enforceRateLimit(`shopGenImg_${decoded?.uid || 'admin'}`, 20, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Limite temporário de gerações de imagem atingido. Aguarde alguns instantes.' });
    return;
  }

  const geminiAuth = getServerGeminiAuth();

  const body = (req.body || {}) as {
    productImages?: InlineImagePayload[];
    productImageUrls?: string[];
    shots?: ProductAiShotRequest[];
  };

  if (!Array.isArray(body.shots) || body.shots.length === 0 || body.shots.length > 4) {
    res.status(400).json({ error: 'Solicite entre 1 e 4 variações de imagem por geração.' });
    return;
  }

  try {
    const inlineProducts = await resolveInlineProductImages(body.productImages, body.productImageUrls);

    if (inlineProducts.length === 0) {
      res.status(400).json({ error: 'Envie ao menos uma imagem base válida do produto.' });
      return;
    }

    const refCache = new Map<string, InlineImagePayload>();
    const resolvedShots: ProductAiShotRequest[] = [];
    for (const rawShot of body.shots.slice(0, 4)) {
      if (rawShot.referenceStoragePath && !rawShot.referenceImage) {
        let loaded = refCache.get(rawShot.referenceStoragePath);
        if (!loaded) {
          loaded = await loadAiReferenceInlinePayload(
            storageAdmin,
            STORAGE_BUCKET,
            rawShot.referenceStoragePath,
          );
          refCache.set(rawShot.referenceStoragePath, loaded);
        }
        resolvedShots.push({ ...rawShot, referenceImage: loaded });
      } else {
        resolvedShots.push(rawShot);
      }
    }

    const result = await generateProductImagesWithNanoBanana({
      productImages: inlineProducts,
      shots: resolvedShots,
      apiKey: geminiAuth,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/shop/generate-images', {
      origin: 'functions -> /api/shop/generate-images',
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
    });
    res.status(502).json({
      error: (err as Error)?.message || 'Falha ao gerar imagens do produto com IA.',
    });
  }
});

app.post('/api/shop/energy-pack/generate-can-texture', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autorizada pode gerar texturas 3D de energéticos.' });
    return;
  }

  const allowed = await enforceRateLimit(`energyCanTex_${decoded?.uid || 'admin'}`, 25, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Limite temporário de gerações atingido. Aguarde alguns instantes.' });
    return;
  }

  const body = (req.body || {}) as {
    image?: InlineImagePayload;
    imageUrl?: string;
    flavorName?: string;
    canSize?: '473ml' | '269ml';
  };

  try {
    const inlineImages = await resolveInlineProductImages(
      body.image ? [body.image] : undefined,
      body.imageUrl ? [body.imageUrl] : undefined,
    );
    if (inlineImages.length === 0) {
      res.status(400).json({ error: 'Envie uma imagem 2D válida da latinha para gerar a textura 3D.' });
      return;
    }

    const canSize = body.canSize === '269ml' ? '269ml' : '473ml';
    const result = await generateEnergyCanTextureWithNanoBanana({
      sourceImage: inlineImages[0],
      flavorName: String(body.flavorName || 'Energético').trim(),
      canSize,
      apiKey: getServerGeminiAuth(),
    });
    res.json({ ok: true, mimeType: result.mimeType, dataUrl: result.dataUrl });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/shop/energy-pack/generate-can-texture', {
      origin: 'functions -> /api/shop/energy-pack/generate-can-texture',
      message: (err as Error)?.message,
    });
    res.status(502).json({
      error: (err as Error)?.message || 'Falha ao transformar a imagem 2D em textura 3D.',
    });
  }
});

app.post('/api/shop/generate-description', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autorizada pode gerar descrições com IA.' });
    return;
  }

  const allowed = await enforceRateLimit(`shopGenDesc_${decoded?.uid || 'admin'}`, 35, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Limite temporário de gerações de descrição atingido. Aguarde alguns instantes.' });
    return;
  }

  const geminiAuth = getServerGeminiAuth();
  const body = (req.body || {}) as {
    name?: string;
    category?: string;
    sizes?: Array<{ size: string; stock?: number }>;
    details?: string[];
    currentDescription?: string;
    productImages?: InlineImagePayload[];
    productImageUrls?: string[];
  };

  if (!body.name?.trim()) {
    res.status(400).json({ error: 'Informe o nome do produto para gerar a descrição.' });
    return;
  }

  try {
    const inlineProducts = await resolveInlineProductImages(body.productImages, body.productImageUrls);
    const result = await generateProductDescriptionWithFlashLite({
      name: body.name,
      category: body.category,
      sizes: body.sizes,
      details: body.details,
      currentDescription: body.currentDescription,
      productImages: inlineProducts,
      apiKey: geminiAuth,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/shop/generate-description', {
      origin: 'functions -> /api/shop/generate-description',
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
    });
    res.status(502).json({
      error: (err as Error)?.message || 'Falha ao gerar descrição do produto com IA.',
    });
  }
});

app.post('/api/club/verify-comparison', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autorizada pode verificar a tabela do Clube.' });
    return;
  }

  const allowed = await enforceRateLimit(`clubVerifyCompare_${decoded?.uid || 'admin'}`, 35, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Limite temporário de verificações atingido. Aguarde alguns instantes.' });
    return;
  }

  const body = (req.body || {}) as {
    plans?: Record<'comum' | 'raro' | 'epico' | 'lendario', PlanSummaryForComparison>;
    deterministicRows?: ComparisonRowInput[];
  };

  if (!body.plans || !Array.isArray(body.deterministicRows)) {
    res.status(400).json({ error: 'Informe os planos e as linhas determinísticas para verificação.' });
    return;
  }

  try {
    const geminiAuth = getServerGeminiAuth();
    const result = await verifyClubComparisonWithGemini({
      plans: body.plans,
      deterministicRows: body.deterministicRows,
      apiKey: geminiAuth,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    console.warn('[CAMBLU-API] Fallback determinístico em /api/club/verify-comparison', {
      message: (err as Error)?.message,
    });
    res.json({
      ok: true,
      rows: body.deterministicRows.slice(0, 30),
      verifiedByAi: false,
      summary: 'Mantida a tabela determinística padrão.',
    });
  }
});

app.post('/api/profile/verify-enrollment', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    res.status(401).json({ error: 'Faça login para verificar seu resumo de matrícula.' });
    return;
  }

  const uid = decoded.uid;
  const allowed = await enforceRateLimit(`verifyEnroll_${uid}`, 5, 15 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({
      error: 'Muitas tentativas seguidas de verificação de matrícula. Aguarde alguns minutos e tente novamente.',
    });
    return;
  }
  try {
    const userRef = db.collection('users').doc(uid);
    const snap = await userRef.get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Perfil de usuário não encontrado.' });
      return;
    }

    const u = snap.data() || {};
    if (u.affiliation === 'externo') {
      res.status(400).json({ error: 'A verificação de matrícula se aplica apenas a acadêmicos da FURB.' });
      return;
    }

    const safePdfUrl = isSafeEnrollmentPdfUrl(u.enrollmentSummaryUrl, uid);
    if (!safePdfUrl) {
      res.status(400).json({ error: 'Envie o PDF do resumo de matrícula antes de iniciar a verificação.' });
      return;
    }

    const pdfResp = await fetch(safePdfUrl, { signal: AbortSignal.timeout(12_000) });
    if (!pdfResp.ok) {
      res.status(502).json({ error: 'Não foi possível baixar o PDF do resumo de matrícula para verificação.' });
      return;
    }

    const buf = Buffer.from(await pdfResp.arrayBuffer());
    if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
      res.status(400).json({ error: 'O PDF enviado está vazio ou excede o limite de 10 MB.' });
      return;
    }

    const studentName = typeof u.name === 'string' ? u.name.trim() : '';
    if (!studentName) {
      res.status(400).json({ error: 'Informe seu nome completo no perfil antes de verificar o resumo de matrícula.' });
      return;
    }

    const geminiAuth = getServerGeminiAuth();
    const result = await verifyEnrollmentSummaryWithFlashLite({
      pdfBase64: buf.toString('base64'),
      studentName,
      apiKey: geminiAuth,
    });

    const nowIso = new Date().toISOString();
    await userRef.update({
      enrollmentVerified: result.verified,
      enrollmentVerifiedAt: nowIso,
      enrollmentVerifiedUntil: result.verified && result.validUntil ? result.validUntil : FieldValue.delete(),
      enrollmentVerificationSemester: result.semester,
      enrollmentVerificationReason: result.reason,
      updatedAt: nowIso,
    });

    res.json({
      ok: true,
      verified: result.verified,
      isFurb: result.isFurb,
      isMedicine: result.isMedicine,
      isCurrentSemester: result.isCurrentSemester,
      isNameMatch: result.isNameMatch,
      semester: result.semester,
      validUntil: result.validUntil,
      verifiedAt: nowIso,
      reason: result.reason,
    });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/profile/verify-enrollment', {
      origin: 'functions -> /api/profile/verify-enrollment',
      uid,
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
    });
    res.status(502).json({
      error: (err as Error)?.message || 'Não foi possível verificar o resumo de matrícula no momento.',
    });
  }
});

app.get('/sitemap.xml', async (req, res) => {
  const siteOrigin = resolveSiteOrigin(req);
  const today = new Date().toISOString().slice(0, 10);

  try {
    const [eventsSnap, productsSnap] = await Promise.all([
      db.collection('events').where('published', '==', true).get(),
      db.collection('products').where('active', '==', true).get(),
    ]);

    const urls: Array<{ loc: string; changefreq: string; priority: string; lastmod?: string }> =
      PUBLIC_ROUTE_SEO_LIST.filter((entry) => entry.indexable).map((entry) => ({
        loc: entry.path === '/' ? `${siteOrigin}/` : `${siteOrigin}${entry.path}`,
        changefreq: entry.changefreq,
        priority: entry.priority,
        lastmod: today,
      }));

    eventsSnap.docs.forEach((docSnap) => {
      const d = docSnap.data();
      const slug = String(d.slug || docSnap.id).trim();
      if (!slug) return;
      urls.push({
        loc: `${siteOrigin}/eventos/${encodeURIComponent(slug)}`,
        changefreq: 'weekly',
        priority: '0.8',
        lastmod: typeof d.updatedAt === 'string' ? d.updatedAt.slice(0, 10) : today,
      });
    });

    productsSnap.docs.forEach((docSnap) => {
      const d = docSnap.data();
      const slug = String(d.slug || docSnap.id).trim();
      if (!slug) return;
      urls.push({
        loc: `${siteOrigin}/lojinha/${encodeURIComponent(slug)}`,
        changefreq: 'weekly',
        priority: '0.8',
        lastmod: typeof d.updatedAt === 'string' ? d.updatedAt.slice(0, 10) : today,
      });
    });

    const xmlBody = urls
      .map(
        (u) =>
          `  <url><loc>${escapeHtml(u.loc)}</loc><lastmod>${escapeHtml(
            u.lastmod || today,
          )}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
      )
      .join('\n');

    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=300, s-maxage=900');
    res.status(200).send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlBody}\n</urlset>`,
    );
  } catch (err) {
    console.error('[CAMBLU-API] Erro ao gerar /sitemap.xml', {
      origin: 'functions -> /sitemap.xml',
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
    });
    res.status(500).type('text/plain').send('Erro ao gerar sitemap.xml');
  }
});

/**
 * API aberta do Clube CAMBLU (`GET /api/clube/status`).
 * Consulta assinatura por `cpf` ou `email` e retorna apenas o status não sensível (`active`, `tier`, `tierCode` 0..4 e `validUntil`).
 */
app.get('/api/clube/status', async (req, res) => {
  const allowed = await enforceRateLimit(`clubeStatus_${getClientIp(req)}`, 60, 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Muitas consultas em sequência. Aguarde um minuto e tente novamente.' });
    return;
  }

  const rawCpf = typeof req.query.cpf === 'string' ? digitsOnly(req.query.cpf) : '';
  const rawEmail = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : '';

  if (!rawCpf && !rawEmail) {
    res.status(400).json({ error: 'Informe cpf ou email na query.' });
    return;
  }
  if (rawCpf && !isValidCpfServer(rawCpf)) {
    res.status(400).json({ error: 'CPF inválido informado na consulta.' });
    return;
  }

  try {
    let snap;
    if (rawCpf) {
      snap = await db.collection('users').where('cpf', '==', rawCpf).limit(2).get();
    } else {
      snap = await db.collection('users').where('email', '==', rawEmail).limit(1).get();
    }

    res.set('Cache-Control', 'no-store');

    if (snap.empty) {
      res.json({ active: false, tier: 'none', tierCode: 0, validUntil: null });
      return;
    }

    if (rawCpf && snap.size > 1) {
      console.warn('[CAMBLU-API] CPF duplicado detectado em /api/clube/status', {
        docCount: snap.size,
      });
    }

    const chosenDoc =
      rawCpf && snap.size > 1
        ? snap.docs.find((docSnap) => docSnap.data()?.enrollmentVerified === true) || snap.docs[0]
        : snap.docs[0];
    const u = chosenDoc.data();
    const validUntil = u.membershipValidUntil || null;
    const stillValid = Boolean(
      u.membershipActive && (!validUntil || new Date(validUntil).getTime() > Date.now()),
    );
    const activeTier = (stillValid ? u.membershipTier || 'none' : 'none') as MembershipTier;
    const tierCode = getMembershipTierCode(activeTier, stillValid);

    res.json({
      active: tierCode > 0,
      tier: tierCode > 0 ? activeTier : 'none',
      tierCode,
      validUntil,
    });
  } catch (err) {
    console.error('[CAMBLU-API] Erro ao consultar status do Clube', {
      origin: 'functions -> /api/clube/status',
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
    });
    res.status(500).json({ error: 'Não foi possível consultar o status da assinatura.' });
  }
});

// Progresso público agregado da Promoção por Turma (sem expor PII)
app.get('/api/clube/promocao/:id', async (req, res) => {
  const allowed = await enforceRateLimit(`clubePromo_${getClientIp(req)}`, 60, 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Muitas consultas à promoção em sequência. Aguarde um instante.' });
    return;
  }

  const promoId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!promoId || promoId.length > 120) {
    res.status(400).json({ error: 'Identificador da promoção inválido.' });
    return;
  }

  try {
    const promoSnap = await db.collection('clubPromotions').doc(promoId).get();
    if (!promoSnap.exists) {
      res.status(404).json({ error: 'Promoção não encontrada.' });
      return;
    }

    const promo = promoSnap.data() as {
      title?: string;
      startDate?: string;
      goalCount?: number;
      turmas?: string[];
      prizeName?: string;
      isTshirtPrize?: boolean;
    };

    const turmas = Array.isArray(promo.turmas)
      ? promo.turmas.map((t) => String(t).trim()).filter(Boolean)
      : [];
    const goalCount = Math.max(1, Number(promo.goalCount || 1));
    const startBoundaryStr = promo.startDate
      ? /^\d{4}-\d{2}-\d{2}$/.test(promo.startDate.trim())
        ? `${promo.startDate.trim()}T00:00:00`
        : promo.startDate
      : '';
    const startBoundary = startBoundaryStr ? new Date(startBoundaryStr) : null;
    const startMs = startBoundary && !Number.isNaN(startBoundary.getTime()) ? startBoundary.getTime() : 0;

    const counts = new Map<string, number>();
    for (const t of turmas) counts.set(t, 0);

    if (turmas.length > 0) {
      const usersSnap = await db
        .collection('users')
        .where('membershipActive', '==', true)
        .get();

      for (const docSnap of usersSnap.docs) {
        const u = docSnap.data();
        if (u.affiliation !== 'FURB' || !u.turma) continue;
        const cleanTurma = String(u.turma).trim();
        if (!counts.has(cleanTurma)) continue;

        const validUntil = u.membershipValidUntil ? new Date(u.membershipValidUntil).getTime() : null;
        if (validUntil && validUntil <= Date.now()) continue;
        if (!u.membershipTier || u.membershipTier === 'none') continue;

        let subMs = 0;
        if (u.membershipSubscribedAt) {
          const d = new Date(u.membershipSubscribedAt).getTime();
          if (!Number.isNaN(d)) subMs = d;
        } else if (u.membershipValidUntil) {
          const d = new Date(u.membershipValidUntil);
          if (!Number.isNaN(d.getTime())) {
            d.setMonth(d.getMonth() - (u.membershipCycle === 'semestral' ? 6 : 1));
            subMs = d.getTime();
          }
        } else if (u.updatedAt) {
          const d = new Date(u.updatedAt).getTime();
          if (!Number.isNaN(d)) subMs = d;
        }

        if (startMs > 0 && subMs < startMs) continue;
        counts.set(cleanTurma, (counts.get(cleanTurma) || 0) + 1);
      }
    }

    const leaderboard = Array.from(counts.entries())
      .map(([turma, count]) => ({
        turma,
        count,
        goalCount,
        percent: Math.min(100, Math.round((count / goalCount) * 100)),
        goalReached: count >= goalCount,
      }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return a.turma.localeCompare(b.turma, 'pt-BR', { numeric: true });
      });

    res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
    res.json({
      promotion: {
        id: promoSnap.id,
        title: promo.title || 'Promoção por Turma',
        startDate: promo.startDate || '',
        goalCount,
        turmas,
        prizeName: promo.prizeName || '',
        isTshirtPrize: Boolean(promo.isTshirtPrize),
      },
      leaderboard,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[CAMBLU-API] Erro ao consultar promoção por turma', {
      origin: 'functions -> /api/clube/promocao/:id',
      promoId,
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Não foi possível carregar o progresso da promoção.' });
  }
});

// Validação pública de Carteirinha de Estudante via UID (QR Code)
app.get('/api/clube/cartao/verify', async (req, res) => {
  const allowed = await enforceRateLimit(`cartaoVerify_${getClientIp(req)}`, 45, 60 * 1000);
  if (!allowed) {
    res.status(429).json({ valid: false, error: 'Limite temporário de verificações atingido. Aguarde um instante.' });
    return;
  }

  const uid = typeof req.query.uid === 'string' ? req.query.uid.trim() : '';
  if (!uid || uid.length > 128) {
    res.status(400).json({ valid: false, error: 'Informe o identificador da carteirinha.' });
    return;
  }

  try {
    const snap = await db.collection('users').doc(uid).get();
    res.set('Cache-Control', 'no-store');

    if (!snap.exists) {
      res.status(404).json({
        found: false,
        valid: false,
        active: false,
        tier: 'none',
        tierCode: 0,
        tierName: MEMBERSHIP_TIER_NAME_MAP.none,
        reason: 'Carteirinha de estudante não encontrada.',
        verifiedAt: new Date().toISOString(),
      });
      return;
    }

    const u = snap.data() || {};
    const validUntil = u.membershipValidUntil || null;
    const stillValid = Boolean(
      u.membershipActive && (!validUntil || new Date(validUntil).getTime() > Date.now()),
    );
    const rawTier = (u.membershipTier || 'none') as MembershipTier;
    const tierCode = getMembershipTierCode(rawTier, stillValid);
    const active = tierCode > 0;
    const activeTier: MembershipTier = active ? rawTier : 'none';
    const affiliation = u.affiliation === 'externo' ? 'externo' : 'FURB';
    const isFurbStudent = affiliation === 'FURB';
    const safePdfUrl = isFurbStudent ? isSafeEnrollmentPdfUrl(u.enrollmentSummaryUrl, uid) : undefined;
    const enrollmentVerified = isFurbStudent
      ? isEnrollmentVerifiedActive({
          affiliation,
          enrollmentSummaryUrl: safePdfUrl,
          enrollmentVerified: u.enrollmentVerified === true,
          enrollmentVerifiedUntil:
            typeof u.enrollmentVerifiedUntil === 'string' ? u.enrollmentVerifiedUntil : null,
        })
      : false;
    const tierName = MEMBERSHIP_TIER_NAME_MAP[activeTier] || MEMBERSHIP_TIER_NAME_MAP.none;

    if (!active) {
      res.json({
        found: true,
        valid: false,
        active: false,
        tier: 'none',
        tierCode: 0,
        tierName: MEMBERSHIP_TIER_NAME_MAP.none,
        validUntil,
        uid,
        name: '',
        cpf: '',
        affiliation,
        institution: isFurbStudent ? 'FURB' : 'Externo (sem vínculo FURB)',
        course: isFurbStudent ? 'Medicina' : 'Visitante / Externo',
        turma: '',
        enrollmentVerified: false,
        profileCompleted: Boolean(u.profileCompleted),
        reason:
          'Assinatura do Clube CAMBLU inativa ou expirada. A Carteirinha de Estudante é liberada a partir do Plano Comum.',
        verifiedAt: new Date().toISOString(),
      });
      return;
    }

    const unverifiedFurbReason =
      isFurbStudent && !enrollmentVerified
        ? u.enrollmentVerifiedUntil && new Date(String(u.enrollmentVerifiedUntil)).getTime() <= Date.now()
          ? 'Verificação do resumo de matrícula expirada para este semestre. Envie um novo resumo em Meu Perfil.'
          : 'Resumo de matrícula em Medicina (FURB) ainda não validado para o semestre atual.'
        : undefined;

    res.json({
      found: true,
      valid: isFurbStudent && enrollmentVerified,
      active: true,
      tier: activeTier,
      tierCode,
      tierName,
      validUntil,
      uid,
      name: String(u.name || ''),
      cpf: maskCpfServer(u.cpf),
      photoURL: typeof u.photoURL === 'string' && u.photoURL.trim() ? u.photoURL.trim() : undefined,
      affiliation,
      institution: isFurbStudent ? 'FURB' : 'Externo (sem vínculo FURB)',
      course: isFurbStudent ? 'Medicina' : 'Visitante / Externo',
      turma: isFurbStudent && u.turma ? String(u.turma).trim() : '',
      enrollmentSummaryUrl: enrollmentVerified ? safePdfUrl : undefined,
      enrollmentVerified,
      enrollmentVerifiedUntil:
        typeof u.enrollmentVerifiedUntil === 'string' ? u.enrollmentVerifiedUntil : null,
      enrollmentVerificationSemester:
        typeof u.enrollmentVerificationSemester === 'string'
          ? u.enrollmentVerificationSemester
          : undefined,
      profileCompleted: Boolean(u.profileCompleted),
      reason: isFurbStudent
        ? unverifiedFurbReason
        : 'Cartão de membro externo ativo no Clube CAMBLU (não vinculado ao curso de Medicina FURB).',
      verifiedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[CAMBLU-API] Erro ao validar carteirinha de estudante', {
      origin: 'functions -> /api/clube/cartao/verify',
      uid,
      message: (err as Error)?.message,
      stack: (err as Error)?.stack,
    });
    res.status(500).json({ valid: false, error: 'Erro ao validar autenticidade da carteirinha.' });
  }
});

// Verificação pública de certificado sem vazamento de CPF completo
app.get('/api/certificates/verify', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
  if (!code || code.length > 120) {
    res.status(400).json({ error: 'Informe o código do certificado.' });
    return;
  }

  try {
    const snap = await db.collection('certificates').where('code', '==', code).limit(1).get();
    res.set('Cache-Control', 'no-store');
    if (snap.empty) {
      res.status(404).json({ valid: false });
      return;
    }

    const c = snap.docs[0].data();
    const cpf = digitsOnly(c.ownerCpf || '');
    const maskedCpf = cpf.length === 11 ? `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**` : '***';
    res.json({
      valid: true,
      code: c.code,
      ownerName: c.ownerName,
      maskedCpf,
      memberCargo: c.memberCargo || undefined,
      certificateKind: c.certificateKind || 'event',
      eventTitle: c.eventTitle,
      eventDateLabel: c.eventDateLabel,
      totalHours: c.totalHours,
      issuedAt: c.issuedAt,
    });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/certificates/verify', {
      origin: 'functions -> /api/certificates/verify',
      code,
      message: (err as Error)?.message,
    });
    res.status(500).json({ valid: false, error: 'Não foi possível verificar o certificado.' });
  }
});

/**
 * Inicia o checkout Stripe (ou emite ingresso gratuito em transação atômica para níveis elegíveis do Clube CAMBLU).
 * Todos os descontos e gratuidades são calculados exclusivamente no servidor.
 */
app.post('/api/checkout/event', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    res.status(401).json({ error: 'Autenticação Google obrigatória.' });
    return;
  }

  const { eventId, lotId, paymentMethod } = req.body as {
    eventId?: string;
    lotId?: string;
    paymentMethod?: 'stripe_pix' | 'stripe_card';
  };
  if (!eventId || !lotId) {
    res.status(400).json({ error: 'eventId e lotId são obrigatórios.' });
    return;
  }

  try {
    const [evSnap, userSnap] = await Promise.all([
      db.collection('events').doc(eventId).get(),
      db.collection('users').doc(decoded.uid).get(),
    ]);

    if (!evSnap.exists || !userSnap.exists) {
      res.status(404).json({ error: 'Evento ou usuário não encontrado.' });
      return;
    }

    const evData = evSnap.data()!;
    if (evData.published === false) {
      res.status(400).json({ error: 'Este evento não está disponível para inscrições.' });
      return;
    }

    const userData = userSnap.data()!;
    const lots = (evData.lots || []) as Array<{
      id: string;
      name: string;
      priceCents: number;
      totalQuantity: number;
      soldQuantity: number;
      qrDefinitions: Array<{
        id: string;
        label: string;
        dateTime: string;
        certificateHours: number;
      }>;
    }>;
    const lot = lots.find((l) => l.id === lotId);
    if (!lot || lot.soldQuantity >= lot.totalQuantity) {
      res.status(400).json({ error: 'Lote indisponível ou esgotado.' });
      return;
    }

    const membershipValid = isMembershipCurrentlyValid(userData);
    const serverClubConfig = await loadServerClubConfig(db);
    const pricing = computeEventPricing(
      lot.priceCents,
      evData,
      (userData.membershipTier || 'none') as MembershipTier,
      membershipValid,
      serverClubConfig,
      userData,
    );

    // Gratuidade pelo Clube (Raro nos eventos regulares, Épico/Lendário em todos incluindo SECIMED) — transação atômica e única por usuário
    if (pricing.finalCents === 0) {
      const existingTicketSnap = await db
        .collection('tickets')
        .where('ownerUid', '==', decoded.uid)
        .where('eventId', '==', evSnap.id)
        .limit(1)
        .get();
      if (!existingTicketSnap.empty) {
        res.status(409).json({ error: 'Você já possui um ingresso emitido para este evento.' });
        return;
      }

      const ticketId = `tkt-free-${evSnap.id.slice(0, 12)}-${decoded.uid.slice(0, 12)}`;
      const ticketRef = db.collection('tickets').doc(ticketId);

      await db.runTransaction(async (tx) => {
        const [freshEvSnap, freshTicketSnap] = await Promise.all([
          tx.get(evSnap.ref),
          tx.get(ticketRef),
        ]);
        if (freshTicketSnap.exists) {
          throw new Error('Você já possui um ingresso emitido para este evento.');
        }
        const freshEvData = freshEvSnap.data() || {};
        const freshLots = (freshEvData.lots || []) as typeof lots;
        const freshLot = freshLots.find((l) => l.id === lot.id);
        if (!freshLot || freshLot.soldQuantity >= freshLot.totalQuantity) {
          throw new Error('Lote indisponível ou esgotado.');
        }

        const qrInstances = (freshLot.qrDefinitions || []).map((q, idx) => ({
          qrCode: generateHighEntropyTicketQrCode(evData.slug, idx),
          definitionId: q.id,
          label: q.label,
          dateTime: q.dateTime,
          certificateHours: q.certificateHours,
          checkedInAt: null,
        }));

        tx.set(ticketRef, {
          id: ticketId,
          eventId: evSnap.id,
          eventSlug: evData.slug,
          eventTitle: evData.title,
          lotId: freshLot.id,
          lotName: freshLot.name,
          ownerUid: decoded.uid,
          ownerName: userData.name || '',
          ownerCpf: userData.cpf || '',
          ownerEmail: userData.email || '',
          paidCents: 0,
          discountReason: pricing.reason || 'Gratuidade Clube CAMBLU',
          status: 'valid',
          purchasedAt: new Date().toISOString(),
          transferHistory: [],
          qrInstances,
          qrCodes: qrInstances.map((q) => q.qrCode),
        });

        tx.update(evSnap.ref, {
          lots: freshLots.map((l) =>
            l.id === freshLot.id ? { ...l, soldQuantity: l.soldQuantity + 1 } : l,
          ),
        });
      });

      res.json({ freeIssued: true, ticketId });
      return;
    }

    const siteOrigin = resolveSiteOrigin(req);
    const stripe = getStripeClient();
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: paymentMethod === 'stripe_pix' ? ['pix', 'card'] : ['card', 'pix'],
      customer_email: userData.email || decoded.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'brl',
            unit_amount: pricing.finalCents,
            product_data: {
              name: `${evData.title} — ${lot.name}`,
              description: pricing.reason || 'Ingresso CAMBLU (taxas Stripe inclusas)',
            },
          },
        },
      ],
      metadata: {
        kind: 'event_ticket',
        uid: decoded.uid,
        eventId: evSnap.id,
        lotId: lot.id,
        discountReason: pricing.reason || '',
      },
      success_url: `${siteOrigin}/meus-ingressos?checkout=success`,
      cancel_url: `${siteOrigin}/eventos/${evData.slug}?checkout=cancelled`,
    });

    res.json({ checkoutUrl: session.url });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/checkout/event', {
      origin: 'functions -> /api/checkout/event',
      uid: decoded.uid,
      eventId,
      message: (err as Error)?.message,
    });
    res.status(400).json({ error: (err as Error)?.message || 'Falha ao iniciar checkout do evento.' });
  }
});

/**
 * Valida estoque e preços no servidor, grava rascunho em `checkoutDrafts` e cria sessão Stripe Checkout para a Lojinha.
 * Aplica automaticamente 10% de desconto quando o comprador possui assinatura ativa do Clube CAMBLU.
 */
app.post('/api/checkout/shop', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    res.status(401).json({ error: 'Autenticação Google obrigatória.' });
    return;
  }

  const { items, paymentMethod } = req.body as {
    items?: Array<{
      productId: string;
      size: string;
      colorName?: string;
      quantity: number;
      extraOptionSelected?: boolean;
      energyPackMeta?: IncomingEnergyPackMeta;
    }>;
    paymentMethod?: 'stripe_pix' | 'stripe_card';
  };
  if (!Array.isArray(items) || items.length === 0 || items.length > 25) {
    res.status(400).json({ error: 'Sacola vazia ou acima do limite permitido.' });
    return;
  }

  try {
    const userSnap = await db.collection('users').doc(decoded.uid).get();
    if (!userSnap.exists) {
      res.status(404).json({ error: 'Perfil do usuário não encontrado.' });
      return;
    }
    const userData = userSnap.data()!;

    let subtotalCents = 0;
    const resolvedItems: Array<{
      productId: string;
      productName: string;
      size: string;
      colorName?: string;
      quantity: number;
      unitPriceCents: number;
      extraOptionSelected?: boolean;
      extraOptionLabel?: string;
      extraOptionDays?: number;
      extraOptionPriceCents?: number;
      energyPackMeta?: Record<string, unknown>;
    }> = [];

    const productCache = new Map<string, FirebaseFirestore.DocumentSnapshot>();
    const requestedQtyByVariant = new Map<string, number>();
    let energyPackConfigCache: ServerEnergyPackConfig | null = null;

    for (const item of items) {
      if (
        !item?.productId ||
        !item?.size ||
        typeof item.quantity !== 'number' ||
        !Number.isInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 20
      ) {
        res.status(400).json({ error: 'Quantidade ou item inválido na sacola.' });
        return;
      }

      const productId = String(item.productId);
      if (productId === SERVER_ENERGY_PACK_PRODUCT_ID) {
        if (!energyPackConfigCache) {
          const epSnap = await db.collection('energyPackConfig').doc('main').get();
          energyPackConfigCache = normalizeServerEnergyPackConfig(
            epSnap.exists ? (epSnap.data() as Record<string, unknown>) : null,
          );
        }
        try {
          const resolvedPack = resolveServerEnergyPackItem(
            energyPackConfigCache,
            item.energyPackMeta,
            item.quantity,
          );
          subtotalCents += resolvedPack.unitPriceCents * resolvedPack.quantity;
          resolvedItems.push(resolvedPack);
        } catch (packErr) {
          res.status(400).json({
            error: packErr instanceof Error ? packErr.message : 'Fardo de Energético inválido.',
          });
          return;
        }
        continue;
      }
      let pSnap = productCache.get(productId);
      if (!pSnap) {
        pSnap = await db.collection('products').doc(productId).get();
        productCache.set(productId, pSnap);
      }
      if (!pSnap.exists || pSnap.data()?.active === false) {
        res.status(400).json({ error: `Produto inválido: ${item.productId}` });
        return;
      }
      const pData = pSnap.data()!;
      const variantKey = `${productId}::${item.size}`;
      const nextRequestedQty = (requestedQtyByVariant.get(variantKey) || 0) + item.quantity;
      requestedQtyByVariant.set(variantKey, nextRequestedQty);

      const sizeObj = (pData.sizes || []).find(
        (s: { size: string; stock: number }) => s.size === item.size,
      );
      if (!sizeObj || sizeObj.stock < nextRequestedQty) {
        res.status(400).json({ error: `Estoque insuficiente para ${pData.name} (${item.size}).` });
        return;
      }
      const cleanColorName =
        typeof item.colorName === 'string' && item.colorName.trim()
          ? item.colorName.trim().slice(0, 80)
          : undefined;
      const extraEnabled = Boolean(pData.extraOption?.enabled);
      const extraSelected = Boolean(item.extraOptionSelected) && extraEnabled;
      const extraPriceCents = extraSelected
        ? Math.max(0, Math.round(Number(pData.extraOption?.priceCents || 0)))
        : 0;
      const unitPriceCents = pData.priceCents + extraPriceCents;
      const extraLabel =
        pData.extraOption?.type === 'fast_delivery'
          ? 'Entrega rápida'
          : String(pData.extraOption?.label || 'Adicional');
      const extraDays = Number(pData.extraOption?.deliveryDays || 0);

      subtotalCents += unitPriceCents * item.quantity;
      resolvedItems.push({
        productId: pSnap.id,
        productName: pData.name,
        size: item.size,
        ...(cleanColorName ? { colorName: cleanColorName } : {}),
        quantity: item.quantity,
        unitPriceCents,
        ...(extraSelected
          ? {
              extraOptionSelected: true,
              extraOptionLabel: extraLabel,
              extraOptionDays: extraDays,
              extraOptionPriceCents: extraPriceCents,
            }
          : {}),
      });
    }

    const membershipValid = isMembershipCurrentlyValid(userData);
    const serverClubConfig = await loadServerClubConfig(db);
    const pricing = computeShopPricing(
      subtotalCents,
      (userData.membershipTier || 'none') as MembershipTier,
      membershipValid,
      serverClubConfig,
      userData,
    );
    if (pricing.totalCents < 50) {
      res.status(400).json({ error: 'Valor mínimo para pagamento via Stripe na Lojinha é R$ 0,50.' });
      return;
    }

    const draftId = `draft-${randomUUID()}`;
    await db.collection('checkoutDrafts').doc(draftId).set({
      uid: decoded.uid,
      items: resolvedItems,
      subtotalCents,
      discountCents: pricing.discountCents,
      totalCents: pricing.totalCents,
      status: 'pending',
      createdAt: new Date().toISOString(),
    });

    const siteOrigin = resolveSiteOrigin(req);
    const stripe = getStripeClient();
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: paymentMethod === 'stripe_pix' ? ['pix', 'card'] : ['card', 'pix'],
      customer_email: userData.email || decoded.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'brl',
            unit_amount: pricing.totalCents,
            product_data: {
              name: 'Pedido Lojinha CAMBLU',
              description: resolvedItems
                .map((i) => `${i.quantity}x ${i.productName} (${i.size}${i.colorName ? ` · ${i.colorName}` : ''})`)
                .join(', ')
                .slice(0, 480),
            },
          },
        },
      ],
      metadata: {
        kind: 'shop_order',
        uid: decoded.uid,
        draftId,
        subtotalCents: String(subtotalCents),
        discountCents: String(pricing.discountCents),
      },
      success_url: `${siteOrigin}/lojinha?checkout=success`,
      cancel_url: `${siteOrigin}/lojinha?checkout=cancelled`,
    });

    res.json({ checkoutUrl: session.url });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/checkout/shop', {
      origin: 'functions -> /api/checkout/shop',
      uid: decoded.uid,
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Não foi possível iniciar o pagamento da Lojinha.' });
  }
});

/**
 * Cria sessão Stripe Checkout para adesão ao Clube CAMBLU (`subscription` no ciclo mensal; `payment` com PIX/cartão no semestral).
 */
app.post('/api/checkout/membership', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    res.status(401).json({ error: 'Autenticação Google obrigatória.' });
    return;
  }

  const { tier, cycle } = req.body as {
    tier?: Exclude<MembershipTier, 'none'>;
    cycle?: MembershipCycle;
  };
  if (!tier || !cycle || !CLUB_PRICE_MAP[tier]?.[cycle]) {
    res.status(400).json({ error: 'Plano ou ciclo inválido.' });
    return;
  }

  try {
    const [serverClubConfig, userSnap] = await Promise.all([
      loadServerClubConfig(db),
      db.collection('users').doc(decoded.uid).get(),
    ]);
    const userData = userSnap.exists ? (userSnap.data() || {}) : {};
    const membershipCurrentlyValid = isMembershipCurrentlyValid(userData);
    const { unitAmount } = resolveServerCheckoutMembershipPrice(
      tier,
      cycle,
      userData,
      membershipCurrentlyValid,
      serverClubConfig,
    );
    if (!unitAmount || unitAmount < 50) {
      res.status(400).json({ error: 'Valor do plano inválido para cobrança no Stripe.' });
      return;
    }
    const planDisplayName = serverClubConfig.plans[tier]?.name || tier.toUpperCase();
    const isMonthly = cycle === 'mensal';
    const siteOrigin = resolveSiteOrigin(req);
    const stripe = getStripeClient();

    const session = await stripe.checkout.sessions.create({
      mode: isMonthly ? 'subscription' : 'payment',
      payment_method_types: isMonthly ? ['card'] : ['card', 'pix'],
      customer_email: decoded.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'brl',
            unit_amount: unitAmount,
            ...(isMonthly ? { recurring: { interval: 'month' } } : {}),
            product_data: {
              name: `Clube CAMBLU — Plano ${planDisplayName} (${cycle})`,
            },
          },
        },
      ],
      metadata: {
        kind: 'club_membership',
        uid: decoded.uid,
        tier,
        cycle,
        priceCents: String(unitAmount),
      },
      success_url: `${siteOrigin}/clube/cartao?assinatura=sucesso`,
      cancel_url: `${siteOrigin}/clube?assinatura=cancelada`,
    });

    res.json({ checkoutUrl: session.url });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/checkout/membership', {
      origin: 'functions -> /api/checkout/membership',
      uid: decoded.uid,
      tier,
      cycle,
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Não foi possível iniciar a assinatura do Clube.' });
  }
});

/**
 * Cancela a assinatura recorrente do Clube CAMBLU no Stripe (quando vinculada) e desativa o benefício em `users/{uid}`.
 */
app.post('/api/club/cancel', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    res.status(401).json({ error: 'Autenticação Google obrigatória.' });
    return;
  }

  try {
    const userRef = db.collection('users').doc(decoded.uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      res.status(404).json({ error: 'Perfil do usuário não encontrado.' });
      return;
    }

    const userData = userSnap.data()!;
    const subId =
      typeof userData.stripeSubscriptionId === 'string'
        ? userData.stripeSubscriptionId.trim()
        : '';

    let stripeCanceled = false;
    if (subId) {
      try {
        const stripe = getStripeClient();
        const existingSub = await stripe.subscriptions.retrieve(subId);
        if (existingSub && existingSub.status !== 'canceled') {
          await stripe.subscriptions.cancel(subId);
          stripeCanceled = true;
        }
      } catch (stripeErr) {
        const code = (stripeErr as { code?: string })?.code;
        if (code !== 'resource_missing') {
          throw stripeErr;
        }
      }
    }

    const updatedAt = new Date().toISOString();
    await userRef.set(
      {
        membershipActive: false,
        membershipTier: 'none',
        membershipCycle: null,
        membershipPriceCents: null,
        membershipValidUntil: null,
        stripeSubscriptionId: null,
        updatedAt,
      },
      { merge: true },
    );

    res.json({ ok: true, stripeCanceled, updatedAt });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/club/cancel', {
      origin: 'functions -> /api/club/cancel',
      uid: decoded.uid,
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Não foi possível cancelar a assinatura do Clube CAMBLU.' });
  }
});

/**
 * Transferência atômica de titularidade de ingresso por CPF (`POST /api/tickets/transfer`).
 * Bloqueia transferências quando qualquer sessão do ingresso já teve presença registrada.
 */
app.post('/api/tickets/transfer', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    res.status(401).json({ error: 'Autenticação obrigatória.' });
    return;
  }

  const allowed = await enforceRateLimit(`ticketTransfer_${decoded.uid}`, 10, 15 * 60 * 1000, {
    failClosed: true,
  });
  if (!allowed) {
    res.status(429).json({ error: 'Muitas tentativas de transferência seguidas. Aguarde alguns minutos.' });
    return;
  }

  const { ticketId, toCpf } = req.body as { ticketId?: string; toCpf?: string };
  const cleanCpf = digitsOnly(toCpf || '');
  if (!ticketId || !isValidCpfServer(cleanCpf)) {
    res.status(400).json({ error: 'ticketId e CPF válido (11 dígitos) são obrigatórios.' });
    return;
  }

  try {
    const ticketRef = db.collection('tickets').doc(ticketId);
    const preTicketSnap = await ticketRef.get();
    if (!preTicketSnap.exists) {
      res.status(404).json({ error: 'Ingresso não encontrado.' });
      return;
    }
    const preTicketData = preTicketSnap.data()!;
    if (preTicketData.ownerUid !== decoded.uid) {
      res.status(403).json({ error: 'Você não é o titular deste ingresso.' });
      return;
    }
    const preQrs = (preTicketData.qrInstances || []) as Array<{ checkedInAt?: string | null }>;
    if (preQrs.some((q) => Boolean(q.checkedInAt))) {
      res.status(400).json({ error: 'Ingressos com presença já registrada não podem ser transferidos.' });
      return;
    }

    const recipientSnap = await db.collection('users').where('cpf', '==', cleanCpf).limit(2).get();
    if (recipientSnap.empty) {
      res.status(400).json({
        error: 'Não foi possível concluir a transferência para o destinatário informado. Verifique os dados da conta destinatária.',
      });
      return;
    }
    if (recipientSnap.size > 1) {
      console.error('[CAMBLU-CRITICAL] Conflito de CPF duplicado em /api/tickets/transfer', {
        uid: decoded.uid,
        matches: recipientSnap.size,
      });
      res.status(400).json({
        error: 'Não foi possível concluir a transferência para o destinatário informado. Entre em contato com o suporte CAMBLU.',
      });
      return;
    }
    const dest = recipientSnap.docs[0].data();
    if (dest.uid === decoded.uid) {
      res.status(400).json({ error: 'O ingresso já pertence à sua conta.' });
      return;
    }

    let updatedTicket: Record<string, unknown> | null = null;

    await db.runTransaction(async (tx) => {
      const tSnap = await tx.get(ticketRef);
      if (!tSnap.exists) throw new Error('Ingresso não encontrado.');
      const tData = tSnap.data()!;
      if (tData.ownerUid !== decoded.uid) {
        throw new Error('Você não é o titular deste ingresso.');
      }
      const qrs = (tData.qrInstances || []) as Array<{ checkedInAt?: string | null }>;
      if (qrs.some((q) => Boolean(q.checkedInAt))) {
        throw new Error('Ingressos com presença já registrada não podem ser transferidos.');
      }

      const logEntry = {
        fromUid: tData.ownerUid,
        fromCpf: tData.ownerCpf,
        toUid: dest.uid,
        toCpf: dest.cpf,
        transferredAt: new Date().toISOString(),
      };
      const nextHistory = [...(tData.transferHistory || []), logEntry];
      tx.update(ticketRef, {
        ownerUid: dest.uid,
        ownerName: dest.name,
        ownerCpf: dest.cpf,
        ownerEmail: dest.email,
        transferHistory: nextHistory,
      });
      updatedTicket = {
        ...tData,
        ownerUid: dest.uid,
        ownerName: dest.name,
        ownerCpf: dest.cpf,
        ownerEmail: dest.email,
        transferHistory: nextHistory,
      };
    });

    res.json({ ok: true, ticket: updatedTicket });
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao transferir ingresso em /api/tickets/transfer', {
      origin: 'functions -> /api/tickets/transfer',
      uid: decoded.uid,
      ticketId,
      message: (err as Error)?.message,
    });
    res.status(400).json({ error: (err as Error)?.message || 'Falha ao transferir ingresso.' });
  }
});

/**
 * Check-in administrativo de QR Code (`POST /api/tickets/checkin`).
 * Valida pertencimento ao evento, impede duplicidade em transação e gera/atualiza automaticamente o certificado do participante.
 */
app.post('/api/tickets/checkin', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autorizada pode validar ingressos.' });
    return;
  }

  const { qrCode, expectedEventId } = req.body as { qrCode?: string; expectedEventId?: string };
  const cleanQr = typeof qrCode === 'string' ? qrCode.trim() : '';
  const cleanExpectedEventId = typeof expectedEventId === 'string' ? expectedEventId.trim() : '';
  if (!cleanQr || cleanQr.length > 160) {
    res.status(400).json({ error: 'qrCode obrigatório.' });
    return;
  }

  try {
    let targetDoc: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    const indexedSnap = await db
      .collection('tickets')
      .where('qrCodes', 'array-contains', cleanQr)
      .limit(1)
      .get();
    if (!indexedSnap.empty) {
      targetDoc = indexedSnap.docs[0];
    } else if (cleanExpectedEventId) {
      // Fallback estritamente restrito ao evento aberto para ingressos legados sem o campo indexado `qrCodes`
      const legacySnap = await db.collection('tickets').where('eventId', '==', cleanExpectedEventId).get();
      targetDoc = legacySnap.docs.find((d) =>
        ((d.data().qrInstances || []) as Array<{ qrCode: string }>).some((q) => q.qrCode === cleanQr),
      );
    }

    if (!targetDoc) {
      res.status(404).json({ error: 'QR Code não encontrado.' });
      return;
    }

    const certId = `cert-${targetDoc.id}`;
    const certRef = db.collection('certificates').doc(certId);

    let checkInResult: {
      status: 'ok' | 'already' | 'wrong_event';
      ownerName?: string;
      eventTitle?: string;
      qrLabel?: string;
      totalHours?: number;
      now?: string;
    } = { status: 'ok' };

    await db.runTransaction(async (tx) => {
      const freshSnap = await tx.get(targetDoc!.ref);
      if (!freshSnap.exists) {
        throw new Error('Ingresso não encontrado.');
      }
      const tData = freshSnap.data()!;
      if (cleanExpectedEventId && tData.eventId !== cleanExpectedEventId) {
        checkInResult = {
          status: 'wrong_event',
          eventTitle: String(tData.eventTitle || 'outro evento'),
        };
        return;
      }

      const existingQrs = (tData.qrInstances || []) as Array<{
        qrCode: string;
        label?: string;
        certificateHours: number;
        checkedInAt?: string | null;
        checkedInBy?: string | null;
      }>;
      const targetQrInstance = existingQrs.find((q) => q.qrCode === cleanQr);
      if (!targetQrInstance) {
        throw new Error('QR Code não encontrado no ingresso.');
      }
      if (targetQrInstance.checkedInAt) {
        checkInResult = {
          status: 'already',
          ownerName: String(tData.ownerName || 'o participante'),
          qrLabel: targetQrInstance.label,
        };
        return;
      }

      const [evSnap, existingCertSnap] = await Promise.all([
        tx.get(db.collection('events').doc(String(tData.eventId))),
        tx.get(certRef),
      ]);
      const evData = evSnap.exists ? evSnap.data() || {} : {};
      const existingCertData = existingCertSnap.exists ? existingCertSnap.data() || {} : null;

      const now = new Date().toISOString();
      const nextQrs = existingQrs.map((q) =>
        q.qrCode === cleanQr && !q.checkedInAt
          ? { ...q, checkedInAt: now, checkedInBy: access.email || ADMIN_EMAIL }
          : q,
      );
      const qrCodes = nextQrs.map((q) => q.qrCode).filter(Boolean);
      const totalHours = nextQrs
        .filter((q) => Boolean(q.checkedInAt))
        .reduce((acc, q) => acc + (q.certificateHours || 0), 0);

      const certCode =
        typeof existingCertData?.code === 'string' && existingCertData.code.trim()
          ? existingCertData.code
          : generateEventCertificateCode();

      tx.update(freshSnap.ref, { qrInstances: nextQrs, qrCodes });
      tx.set(
        certRef,
        {
          id: certId,
          code: certCode,
          ticketId: targetDoc!.id,
          eventId: tData.eventId,
          eventTitle: tData.eventTitle,
          eventDateLabel: evData.startAt ? new Date(evData.startAt).toLocaleDateString('pt-BR') : 'Blumenau/SC',
          ownerUid: tData.ownerUid,
          ownerName: tData.ownerName,
          ownerCpf: tData.ownerCpf,
          ...(tData.ownerEmail ? { ownerEmail: String(tData.ownerEmail).trim().toLowerCase() } : {}),
          totalHours,
          issuedAt: now,
          templateConfig: evData.certificateTemplate || null,
        },
        { merge: true },
      );

      checkInResult = {
        status: 'ok',
        ownerName: String(tData.ownerName || ''),
        qrLabel: targetQrInstance.label,
        totalHours,
        now,
      };
    });

    if (checkInResult.status === 'wrong_event') {
      res.status(409).json({
        code: 'wrong_event',
        error: `Este QR Code pertence a "${checkInResult.eventTitle}", não ao evento aberto.`,
      });
      return;
    }

    if (checkInResult.status === 'already') {
      res.status(409).json({
        code: 'already_checked_in',
        error: `Este QR Code já teve presença registrada para ${checkInResult.ownerName}.`,
      });
      return;
    }

    res.json({
      ok: true,
      totalHours: checkInResult.totalHours || 0,
      ownerName: checkInResult.ownerName || '',
      qrLabel: checkInResult.qrLabel,
    });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em /api/tickets/checkin', {
      origin: 'functions -> /api/tickets/checkin',
      message: (err as Error)?.message,
    });
    res.status(500).json({ error: 'Falha ao registrar presença.' });
  }
});

// ============================================================================
// Central de Ouvidoria, Demandas, Diário Oficial e CAMBLU Mulher
// ============================================================================

function readOptionalSecret(secret: { value(): string }): string {
  try {
    return secret.value() || '';
  } catch {
    return '';
  }
}

function getEmailTransportConfig() {
  return {
    resendApiKey: readOptionalSecret(resendApiKey),
    smtpUser: ADMIN_EMAIL,
    smtpPass: readOptionalSecret(smtpPass),
    fromAddress: process.env.EMAIL_FROM || DEFAULT_NOREPLY_FROM,
    defaultReplyTo: ADMIN_EMAIL,
  };
}

async function sendDemandEmail(params: SendTransactionalEmailParams): Promise<boolean> {
  return sendTransactionalEmail(params, getEmailTransportConfig());
}

async function sendEmailBestEffort(
  params: SendTransactionalEmailParams,
  timeoutMs = 5000,
): Promise<boolean> {
  return sendTransactionalEmailBestEffort(params, getEmailTransportConfig(), timeoutMs);
}

type DemandCallerRole = 'admin' | 'owner' | 'anonymous';

async function findDemandById(demandId: string): Promise<{
  ref: FirebaseFirestore.DocumentReference;
  snap: FirebaseFirestore.DocumentSnapshot;
  isConfidentialCollection: boolean;
} | null> {
  const regularRef = db.collection('demands').doc(demandId);
  const regularSnap = await regularRef.get();
  if (regularSnap.exists) {
    return { ref: regularRef, snap: regularSnap, isConfidentialCollection: false };
  }
  const confidentialRef = db.collection('confidentialDemands').doc(demandId);
  const confidentialSnap = await confidentialRef.get();
  if (confidentialSnap.exists) {
    return { ref: confidentialRef, snap: confidentialSnap, isConfidentialCollection: true };
  }
  return null;
}

async function resolveDemandCaller(
  req: Request,
  demand: ServerDemandDoc,
  creds?: { protocolNumber?: unknown; accessKey?: unknown },
): Promise<DemandCallerRole | null> {
  const decoded = await verifyBearerToken(req);
  if (decoded) {
    const access = await resolveAdminAccess(db, decoded);
    if (access.isAdmin && (!demand.confidential || access.canAccessCambluMulher)) {
      return 'admin';
    }
    const isOwnerOrParticipant =
      (demand.trackingMode === 'account' && demand.ownerUid && decoded.uid === demand.ownerUid) ||
      (Array.isArray(demand.participantUids) && demand.participantUids.includes(decoded.uid));
    if (isOwnerOrParticipant) {
      return 'owner';
    }
  }
  if (creds?.accessKey) {
    const keyStr = String(creds.accessKey);
    const reqProto = creds.protocolNumber ? normalizeProtocolNumber(creds.protocolNumber) : '';
    if (
      demand.trackingMode === 'anonymous' &&
      (!reqProto || reqProto === demand.protocolNumber) &&
      verifyAccessKeyServer(demand.protocolNumber, keyStr, demand.accessKeyHash)
    ) {
      return 'anonymous';
    }
    if (Array.isArray(demand.mergedAccessCredentials)) {
      const matched = demand.mergedAccessCredentials.some(
        (cred) =>
          (!reqProto || reqProto === cred.protocolNumber || reqProto === demand.protocolNumber) &&
          verifyAccessKeyServer(cred.protocolNumber, keyStr, cred.accessKeyHash),
      );
      if (matched) return 'anonymous';
    }
  }
  return null;
}

async function ensureMulherUnlockedForAdmin(
  req: Request,
  role: DemandCallerRole | null,
  demand: ServerDemandDoc,
): Promise<{ ok: boolean; error?: string; access?: AdminAccessResolution }> {
  if (role !== 'admin' || !demand.confidential) {
    return { ok: true };
  }
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
    return { ok: false, error: 'Acesso restrito às diretoras autorizadas para o canal CAMBLU Mulher.' };
  }
  const secretHex = await getMulherSigningKeyHex();
  if (!verifyMulherUnlockToken(req.header('x-mulher-unlock-token'), decoded.uid, secretHex)) {
    return {
      ok: false,
      error: 'Desbloqueie o canal CAMBLU Mulher com o PIN de 6 dígitos no painel antes desta operação.',
    };
  }
  return { ok: true, access };
}

// Autuação (abertura) de demanda regular ou relato sigiloso CAMBLU Mulher
app.post('/api/demands/send', async (req, res) => {
  const clientIp = getClientIp(req);
  const sendAllowed = await enforceRateLimit(`demandSend_${clientIp}`, 8, 10 * 60 * 1000);
  if (!sendAllowed) {
    res.status(429).json({
      error: 'Muitas solicitações enviadas em sequência. Aguarde alguns minutos e tente novamente.',
    });
    return;
  }

  const { topic, subject, trackingMode, anonymous, userAllowsPublic, senderName, senderEmail, turma, message } = req.body as {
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
          to: ADMIN_EMAIL,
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

// Lista processos vinculados à Conta Google do usuário autenticado (inclui relatos próprios do CAMBLU Mulher)
app.get('/api/demands/mine', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  if (!decoded) {
    res.status(401).json({ error: 'Faça login para consultar seus processos.' });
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

// Lista relatos sigilosos do CAMBLU Mulher (exclusivo para diretora autorizada com PIN desbloqueado)
app.get('/api/demands/confidential/list', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
    res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas do CAMBLU Mulher.' });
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

// Consulta de processo por número de protocolo (+ chave de acesso para anônimo ou Bearer Token para titular/admin)
app.post('/api/demands/lookup', async (req, res) => {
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

  const { protocolNumber, accessKey } = req.body as {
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

    // Se o protocolo consultado já tiver sido unificado em outro processo principal, redireciona para o processo unificado
    if (demand.mergedIntoId) {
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

// Upload de anexo privado vinculado a uma movimentação do processo (PDF, JPG, PNG ou WEBP até 10 MB)
app.post('/api/demands/:id/attachments', async (req, res) => {
  const attachAllowed = await enforceRateLimit(`demandAttach_${getClientIp(req)}`, 30, 10 * 60 * 1000);
  if (!attachAllowed) {
    res.status(429).json({ error: 'Muitos envios de anexos em sequência. Aguarde alguns minutos.' });
    return;
  }

  const demandId = String(req.params.id || '').trim();
  const { eventId, fileName, contentType, dataBase64, protocolNumber, accessKey } = req.body as {
    eventId?: string;
    fileName?: string;
    contentType?: string;
    dataBase64?: string;
    protocolNumber?: string;
    accessKey?: string;
  };

  if (!demandId || !eventId || !fileName || !contentType || !dataBase64) {
    res.status(400).json({ error: 'Dados do anexo incompletos.' });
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

    const bucket = storageAdmin.bucket(STORAGE_BUCKET);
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
        if (!freshSnap.exists) throw new Error('Processo não encontrado.');
        const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
        if (countAttachmentsInEvents(fresh.events) >= MAX_TOTAL_ATTACHMENTS_PER_DEMAND) {
          throw new Error(`Limite máximo de ${MAX_TOTAL_ATTACHMENTS_PER_DEMAND} anexos por processo atingido.`);
        }
        const nextEvents = fresh.events.map((ev) => {
          if (ev.id !== eventId) return ev;
          const current = ev.attachments || [];
          if (current.length >= MAX_ATTACHMENTS_PER_EVENT) {
            throw new Error(`Limite de ${MAX_ATTACHMENTS_PER_EVENT} anexos por movimentação atingido.`);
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
    res.status(500).json({ error: (err as Error)?.message || 'Falha ao salvar anexo.' });
  }
});

// Download autenticado/verificado de anexo privado do processo
app.post('/api/demands/:id/attachments/:attachmentId/download', async (req, res) => {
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

  if (!demandId || !attachmentId) {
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
      !allowedAttachmentPrefixes.some((prefix) => found.storagePath.startsWith(prefix))
    ) {
      res.status(404).json({ error: 'Anexo não encontrado neste processo.' });
      return;
    }

    const bucket = storageAdmin.bucket(STORAGE_BUCKET);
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
});

// Manifestação ou resposta do solicitante (juntada de documentos ou resposta a solicitação da diretoria)
app.post('/api/demands/:id/respond', async (req, res) => {
  const allowed = await enforceRateLimit(`demandRespond_${getClientIp(req)}`, 25, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Muitas respostas enviadas em sequência. Aguarde alguns minutos.' });
    return;
  }
  const demandId = String(req.params.id || '').trim();
  const { message, inReplyToEventId, entryKind, eventTitle, protocolNumber, accessKey } = req.body as {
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
      if (!freshSnap.exists) throw new Error('Processo não encontrado.');
      const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
      if (fresh.status === 'finalizada') {
        throw new Error('Este protocolo já foi finalizado.');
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
      : ADMIN_EMAIL;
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
    res.status(500).json({ error: (err as Error)?.message || 'Não foi possível registrar sua resposta.' });
  }
});

// Avaliação de satisfação do atendimento após finalização do protocolo
app.post('/api/demands/:id/evaluate', async (req, res) => {
  const allowed = await enforceRateLimit(`demandEvaluate_${getClientIp(req)}`, 20, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Muitas tentativas em sequência. Aguarde alguns minutos.' });
    return;
  }
  const demandId = String(req.params.id || '').trim();
  const { rating, comment, protocolNumber, accessKey } = req.body as {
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
      if (!freshSnap.exists) throw new Error('Processo não encontrado.');
      const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
      if (fresh.status !== 'finalizada') throw new Error('Protocolo não está finalizado.');
      if (fresh.evaluation) throw new Error('Protocolo já avaliado.');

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
        authorLabel: fresh.anonymous ? 'Solicitante (Anônimo)' : fresh.senderName || fresh.senderEmail || 'Solicitante',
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
    res.status(500).json({ error: (err as Error)?.message || 'Não foi possível salvar sua avaliação.' });
  }
});

// Solicitação de revisão e reabertura de protocolo finalizado com justificativa
app.post('/api/demands/:id/reopen', async (req, res) => {
  const allowed = await enforceRateLimit(`demandReopen_${getClientIp(req)}`, 15, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Muitas solicitações de revisão em sequência. Aguarde alguns minutos.' });
    return;
  }
  const demandId = String(req.params.id || '').trim();
  const { comment, protocolNumber, accessKey } = req.body as {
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
      if (!freshSnap.exists) throw new Error('Processo não encontrado.');
      const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);
      if (fresh.status !== 'finalizada') throw new Error('Protocolo não está finalizado.');

      const nextSequence = (fresh.events[fresh.events.length - 1]?.sequence || fresh.events.length) + 1;
      const nextRevisionCount = (fresh.revisionCount || 0) + 1;

      const revisionEvent: ServerDemandEvent = {
        id: newEventId,
        sequence: nextSequence,
        type: 'revisao',
        authorRole: 'solicitante',
        authorLabel: fresh.anonymous ? 'Solicitante (Anônimo)' : fresh.senderName || fresh.senderEmail || 'Solicitante',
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
      : ADMIN_EMAIL;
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
              `Comentário do solicitante:`,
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
    res.status(500).json({ error: (err as Error)?.message || 'Não foi possível reabrir a demanda.' });
  }
});

// Despachos da diretoria (/back): atualização de tramitação, solicitação ao solicitante ou conclusão do processo
app.post('/api/demands/:id/admin-action', async (req, res) => {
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
  } = req.body as {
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
      if (!freshSnap.exists) throw new Error('Processo não encontrado.');
      const fresh = normalizeStoredDemand(freshSnap.id, freshSnap.data()!);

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
          throw new Error(
            fresh.confidential
              ? 'Relatos sigilosos do CAMBLU Mulher não podem ser publicados no Diário Oficial.'
              : 'O solicitante não autorizou a publicação deste processo no Diário Oficial.',
          );
        }
      }
      const nextIsPublic = requestedPublish && !fresh.confidential && Boolean(fresh.userAllowsPublic);
      const cleanPubDemand =
        typeof publicDemandText === 'string' && publicDemandText.trim()
          ? publicDemandText.trim().slice(0, 4000)
          : fresh.publicDemandText || redactServerText(fresh.message, [fresh.senderName, fresh.senderEmail]);
      const cleanPubRes =
        typeof publicResolutionText === 'string' && publicResolutionText.trim()
          ? publicResolutionText.trim().slice(0, 4000)
          : action === 'finalize'
            ? redactServerText(cleanMessage, [fresh.senderName, fresh.senderEmail])
            : fresh.publicResolutionText || null;
      const cleanPubSubject =
        typeof publicSubject === 'string' && publicSubject.trim()
          ? redactServerText(publicSubject.trim().slice(0, 300), [fresh.senderName, fresh.senderEmail])
          : fresh.publicSubject || null;
      const cleanPubEvents = Array.isArray(publicEvents) && publicEvents.length > 0
        ? publicEvents.slice(0, 50).map((ev, idx) => ({
            id: String(ev?.id || `pub-ev-${idx + 1}`).slice(0, 80),
            sequence: typeof ev?.sequence === 'number' ? ev.sequence : idx + 1,
            type: (ev?.type || 'atualizacao') as ServerDemandEvent['type'],
            authorRole: (ev?.authorRole || 'solicitante') as ServerDemandEvent['authorRole'],
            authorLabel:
              ev?.authorRole === 'diretoria' || ev?.authorRole === 'sistema'
                ? sanitizeHeaderString(ev.authorLabel || 'Diretoria CAMBLU', 120)
                : '[REDACTED]',
            title: redactServerText(String(ev?.title || '').slice(0, 200), [fresh.senderName, fresh.senderEmail]),
            message: redactServerText(String(ev?.message || '').slice(0, 4000), [fresh.senderName, fresh.senderEmail]),
            ...(Array.isArray(ev?.requestedItems) && ev.requestedItems.length > 0
              ? {
                  requestedItems: ev.requestedItems
                    .slice(0, 12)
                    .map((item) => redactServerText(String(item || '').slice(0, 240), [fresh.senderName, fresh.senderEmail])),
                }
              : {}),
            ...(ev?.dueDate ? { dueDate: String(ev.dueDate).slice(0, 32) } : {}),
            ...(ev?.resultingStatus ? { resultingStatus: ev.resultingStatus } : {}),
            createdAt: String(ev?.createdAt || nowIso).slice(0, 40),
          }))
        : fresh.publicEvents;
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
    res.status(500).json({ error: (err as Error)?.message || 'Não foi possível registrar a movimentação.' });
  }
});

// Edição de evento/movimentação registrada no processo pela diretoria (/back)
app.post('/api/demands/:id/events/:eventId/update', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autenticada pode editar eventos do processo.' });
    return;
  }

  const demandId = String(req.params.id || '').trim();
  const eventId = String(req.params.eventId || '').trim();
  const { title, message, dueDate, requestedItems } = req.body as {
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
      if (!snap.exists) throw new Error('Processo não encontrado.');
      const fresh = normalizeStoredDemand(snap.id, snap.data()!);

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
        throw new Error('Evento não encontrado nos autos deste processo.');
      }

      const nextPublicEvents = Array.isArray(fresh.publicEvents)
        ? fresh.publicEvents.map((pubEv) => {
            const matched = nextEvents.find((e) => e.id === pubEv.id);
            if (!matched || matched.id !== eventId) return pubEv;
            return {
              ...pubEv,
              title: redactServerText(matched.title, [fresh.senderName, fresh.senderEmail]),
              message: redactServerText(matched.message, [fresh.senderName, fresh.senderEmail]),
              ...(matched.requestedItems
                ? {
                    requestedItems: matched.requestedItems.map((i) =>
                      redactServerText(i, [fresh.senderName, fresh.senderEmail]),
                    ),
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
    res.status(400).json({ error: (err as Error)?.message || 'Não foi possível editar o evento.' });
  }
});

// Exclusão de evento/movimentação registrada no processo pela diretoria (/back)
app.post('/api/demands/:id/events/:eventId/delete', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin) {
    res.status(403).json({ error: 'Apenas a diretoria autenticada pode excluir eventos do processo.' });
    return;
  }

  const demandId = String(req.params.id || '').trim();
  const eventId = String(req.params.eventId || '').trim();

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
      if (!snap.exists) throw new Error('Processo não encontrado.');
      const fresh = normalizeStoredDemand(snap.id, snap.data()!);

      const targetEv = fresh.events.find((ev) => ev.id === eventId);
      if (!targetEv) {
        throw new Error('Evento não encontrado nos autos deste processo.');
      }
      if (fresh.events.length <= 1 || targetEv.type === 'abertura') {
        throw new Error('Não é possível excluir a autuação inicial do processo.');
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
    res.status(400).json({ error: (err as Error)?.message || 'Não foi possível excluir o evento.' });
  }
});

// Unifica múltiplas demandas sobre o mesmo assunto em um único processo acessível por todos os solicitantes
app.post('/api/demands/merge', async (req, res) => {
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
  } = req.body as {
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

  if (!cleanTargetId || cleanSourceIds.length === 0 || cleanSourceIds.length > 20) {
    res.status(400).json({ error: 'Selecione um processo principal e ao menos uma demanda de origem (máx. 20).' });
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
      const targetRef = colRef.doc(cleanTargetId);
      const sourceRefs = cleanSourceIds.map((sid) => colRef.doc(sid));
      const [targetSnap, ...sourceSnaps] = await Promise.all([
        tx.get(targetRef),
        ...sourceRefs.map((ref) => tx.get(ref)),
      ]);

      if (!targetSnap.exists) {
        throw new Error('Processo principal não encontrado.');
      }
      const target = normalizeStoredDemand(targetSnap.id, targetSnap.data()!);
      if (target.mergedIntoId) {
        throw new Error(`O protocolo ${target.protocolNumber} já foi unificado em outro processo.`);
      }

      const sources: ServerDemandDoc[] = [];
      for (const sSnap of sourceSnaps) {
        if (!sSnap.exists) {
          throw new Error('Uma ou mais demandas selecionadas não pertencem ao mesmo canal ou não existem.');
        }
        const src = normalizeStoredDemand(sSnap.id, sSnap.data()!);
        if (src.mergedIntoId) {
          throw new Error(`A demanda ${src.protocolNumber} já foi unificada anteriormente.`);
        }
        if (src.confidential !== target.confidential) {
          throw new Error('Relatos sigilosos CAMBLU Mulher não podem ser misturados com demandas regulares.');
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
    res.status(400).json({ error: (err as Error)?.message || 'Não foi possível unificar as demandas.' });
  }
});

// Cadastro manual de demanda pela diretoria (/back) com publicação opcional no Diário Oficial
app.post('/api/demands/admin-create', async (req, res) => {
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
  } = req.body as {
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
        throw new Error('Relatos sigilosos do CAMBLU Mulher não podem ser publicados no Diário Oficial.');
      }
      const cleanPubDemand =
        typeof publicDemandText === 'string' && publicDemandText.trim()
          ? publicDemandText.trim().slice(0, 4000)
          : redactServerText(cleanMessage, [cleanSenderName, cleanSenderEmail]);
      const cleanPubRes =
        typeof publicResolutionText === 'string' && publicResolutionText.trim()
          ? publicResolutionText.trim().slice(0, 4000)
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
    res.status(500).json({ error: 'Não foi possível cadastrar a demanda manualmente.' });
  }
});

// Publica, edita redação anonimizada [REDACTED] ou remove processo do Diário Oficial (/back)
app.post('/api/demands/:id/diary', async (req, res) => {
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
  const { isPublic, publicSubject, publicDemandText, publicResolutionText, publicEvents } = req.body as {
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
      if (!snap.exists) throw new Error('Processo não encontrado.');
      const fresh = normalizeStoredDemand(snap.id, snap.data()!);

      const nextIsPublic = Boolean(isPublic);
      if (nextIsPublic && (fresh.confidential || !fresh.userAllowsPublic)) {
        throw new Error(
          fresh.confidential
            ? 'Relatos sigilosos do CAMBLU Mulher não podem ser publicados no Diário Oficial.'
            : 'O solicitante não autorizou a publicação deste processo no Diário Oficial.',
        );
      }
      const nextPubDemand =
        typeof publicDemandText === 'string' && publicDemandText.trim()
          ? publicDemandText.trim().slice(0, 4000)
          : fresh.publicDemandText || redactServerText(fresh.message, [fresh.senderName, fresh.senderEmail]);
      const nextPubRes =
        publicResolutionText === null
          ? null
          : typeof publicResolutionText === 'string'
            ? publicResolutionText.trim().slice(0, 4000) || null
            : fresh.publicResolutionText || null;

      const nextPubSubject =
        typeof publicSubject === 'string' && publicSubject.trim()
          ? redactServerText(publicSubject.trim().slice(0, 300), [fresh.senderName, fresh.senderEmail])
          : fresh.publicSubject || null;
      const nextPubEvents =
        Array.isArray(publicEvents) && publicEvents.length > 0
          ? publicEvents.slice(0, 50).map((ev, idx) => ({
              id: String(ev?.id || `pub-ev-${idx + 1}`).slice(0, 80),
              sequence: typeof ev?.sequence === 'number' ? ev.sequence : idx + 1,
              type: (ev?.type || 'atualizacao') as ServerDemandEvent['type'],
              authorRole: (ev?.authorRole || 'solicitante') as ServerDemandEvent['authorRole'],
              authorLabel:
                ev?.authorRole === 'diretoria' || ev?.authorRole === 'sistema'
                  ? sanitizeHeaderString(ev.authorLabel || 'Diretoria CAMBLU', 120)
                  : '[REDACTED]',
              title: redactServerText(String(ev?.title || '').slice(0, 200), [fresh.senderName, fresh.senderEmail]),
              message: redactServerText(String(ev?.message || '').slice(0, 4000), [fresh.senderName, fresh.senderEmail]),
              ...(Array.isArray(ev?.requestedItems) && ev.requestedItems.length > 0
                ? {
                    requestedItems: ev.requestedItems
                      .slice(0, 12)
                      .map((item) => redactServerText(String(item || '').slice(0, 240), [fresh.senderName, fresh.senderEmail])),
                  }
                : {}),
              ...(ev?.dueDate ? { dueDate: String(ev.dueDate).slice(0, 32) } : {}),
              ...(ev?.resultingStatus ? { resultingStatus: ev.resultingStatus } : {}),
              createdAt: String(ev?.createdAt || nowIso).slice(0, 40),
            }))
          : fresh.publicEvents;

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
    res.status(500).json({ error: (err as Error)?.message || 'Não foi possível atualizar o Diário Oficial.' });
  }
});

// Autorização ou revogação, pelo solicitante, do consentimento de publicação anônima no Diário Oficial
app.post('/api/demands/:id/public-consent', async (req, res) => {
  const allowed = await enforceRateLimit(`demandConsent_${getClientIp(req)}`, 20, 10 * 60 * 1000);
  if (!allowed) {
    res.status(429).json({ error: 'Muitas alterações de consentimento em sequência. Aguarde alguns minutos.' });
    return;
  }
  const demandId = String(req.params.id || '').trim();
  const { userAllowsPublic, protocolNumber, accessKey } = req.body as {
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
      if (!freshSnap.exists) throw new Error('Processo não encontrado.');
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
    res.status(500).json({ error: 'Não foi possível atualizar a preferência de visibilidade.' });
  }
});

// ============================================================================
// Cofre CAMBLU Mulher (/back): PIN de 6 dígitos (scrypt), bloqueio e token HMAC
// ============================================================================
function legacyHashMulherPinSha256(pin: string): string {
  return createHash('sha256').update(`camblu-mulher-pin:v1:${pin}`).digest('hex');
}

function hashMulherPinServer(pin: string): string {
  return hashPinScryptServer(pin);
}

function verifyMulherPinHash(pin: string, storedHash: unknown): { valid: boolean; needsUpgrade: boolean } {
  return verifyPinHashServer(pin, storedHash, legacyHashMulherPinSha256);
}

app.get('/api/demands/mulher-pin/status', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!access.isAdmin || !access.canAccessCambluMulher) {
    res.status(403).json({ error: 'Apenas as diretoras autorizadas para o CAMBLU Mulher podem consultar o PIN.' });
    return;
  }
  try {
    const snap = await db.collection('systemSecrets').doc('cambluMulherPin').get();
    const configured = Boolean(snap.exists && typeof snap.data()?.pinHash === 'string');
    res.json({ ok: true, configured });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em GET /api/demands/mulher-pin/status', err);
    res.status(500).json({ error: 'Não foi possível verificar o status do PIN.' });
  }
});

app.post('/api/demands/mulher-pin/setup', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
    res.status(403).json({ error: 'Apenas as diretoras autorizadas para o CAMBLU Mulher podem alterar o PIN.' });
    return;
  }

  const lockKey = `mulherPinLock_${decoded.uid}`;
  const lockStatus = await getPinLockStatus(lockKey);
  if (lockStatus.locked) {
    res.status(429).json({
      error: `Muitas tentativas incorretas de PIN. Aguarde ${lockStatus.retryMinutes} minuto(s) antes de tentar novamente.`,
    });
    return;
  }

  const { pin, currentPin } = req.body as { pin?: string; currentPin?: string };
  const cleanPin = String(pin || '').trim();
  if (!/^\d{6}$/.test(cleanPin)) {
    res.status(400).json({ error: 'O PIN deve conter exatamente 6 dígitos numéricos.' });
    return;
  }

  try {
    const ref = db.collection('systemSecrets').doc('cambluMulherPin');
    const snap = await ref.get();
    const existingHash = snap.exists ? snap.data()?.pinHash : null;

    if (existingHash) {
      const cleanCurrent = String(currentPin || '').trim();
      const verified = /^\d{6}$/.test(cleanCurrent) && verifyMulherPinHash(cleanCurrent, existingHash).valid;
      if (!verified) {
        await recordPinFailure(lockKey);
        res.status(403).json({ error: 'PIN atual incorreto.' });
        return;
      }
    }

    await clearPinFailures(lockKey);
    await ref.set(
      {
        pinHash: hashMulherPinServer(cleanPin),
        updatedAt: new Date().toISOString(),
        recoveryCodeHash: FieldValue.delete(),
        recoveryExpiresAt: FieldValue.delete(),
        recoveryRequestedForEmail: FieldValue.delete(),
      },
      { merge: true },
    );

    const signingKey = await getMulherSigningKeyHex();
    const unlockToken = createMulherUnlockToken(decoded.uid, signingKey);
    res.json({ ok: true, configured: true, unlockToken });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/setup', err);
    res.status(500).json({ error: 'Não foi possível salvar o PIN do CAMBLU Mulher.' });
  }
});

app.post('/api/demands/mulher-pin/verify', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
    res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas para o CAMBLU Mulher.' });
    return;
  }

  const lockKey = `mulherPinLock_${decoded.uid}`;
  const lockStatus = await getPinLockStatus(lockKey);
  if (lockStatus.locked) {
    res.status(429).json({
      error: `Muitas tentativas incorretas de PIN. Aguarde ${lockStatus.retryMinutes} minuto(s) e tente novamente.`,
    });
    return;
  }

  const { pin } = req.body as { pin?: string };
  const cleanPin = String(pin || '').trim();
  if (!/^\d{6}$/.test(cleanPin)) {
    res.status(400).json({ error: 'Informe um PIN de 6 dígitos numéricos.' });
    return;
  }

  try {
    const ref = db.collection('systemSecrets').doc('cambluMulherPin');
    const snap = await ref.get();
    const existingHash = snap.exists ? snap.data()?.pinHash : null;
    if (!existingHash) {
      res.status(400).json({ error: 'Nenhum PIN cadastrado ainda. Cadastre um PIN de 6 dígitos primeiro.' });
      return;
    }
    const check = verifyMulherPinHash(cleanPin, existingHash);
    if (!check.valid) {
      await recordPinFailure(lockKey);
      res.status(403).json({ error: 'PIN incorreto.' });
      return;
    }
    await clearPinFailures(lockKey);
    if (check.needsUpgrade) {
      await ref.set({ pinHash: hashMulherPinServer(cleanPin), updatedAt: new Date().toISOString() }, { merge: true });
    }
    const signingKey = await getMulherSigningKeyHex();
    const unlockToken = createMulherUnlockToken(decoded.uid, signingKey);
    res.json({ ok: true, verified: true, unlockToken });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/verify', err);
    res.status(500).json({ error: 'Falha ao verificar o PIN.' });
  }
});

app.post('/api/demands/mulher-pin/recover', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!decoded || !access.isAdmin || !access.canAccessCambluMulher || !isValidEmailStrict(access.email)) {
    res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas para o CAMBLU Mulher.' });
    return;
  }

  const recoverAllowed = await enforceRateLimit(`mulherPinRecover_${decoded.uid}`, 3, 15 * 60 * 1000, {
    failClosed: true,
  });
  if (!recoverAllowed) {
    res.status(429).json({ error: 'Aguarde alguns minutos antes de solicitar outro código de recuperação.' });
    return;
  }

  try {
    const recoveryCode = String(randomInt(100000, 1000000));
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    await db
      .collection('systemSecrets')
      .doc('cambluMulherPin')
      .set(
        {
          recoveryCodeHash: hashMulherPinServer(recoveryCode),
          recoveryExpiresAt: expiresAt,
          recoveryRequestedAt: new Date().toISOString(),
          recoveryRequestedForEmail: access.email,
        },
        { merge: true },
      );

    const sent = await sendDemandEmail({
      to: access.email,
      subject: '[CAMBLU Mulher] Código de recuperação de PIN (/back)',
      text: [
        'Foi solicitada a recuperação do PIN de acesso aos relatos sigilosos do CAMBLU Mulher no painel /back.',
        '',
        `Código de verificação (válido por 15 minutos): ${recoveryCode}`,
        '',
        'Se você não solicitou esta recuperação, ignore este e-mail.',
      ].join('\n'),
    });

    if (!sent) {
      res.status(500).json({ error: `Não foi possível enviar o e-mail de recuperação para ${access.email}.` });
      return;
    }

    res.json({ ok: true, sentTo: access.email });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/recover', err);
    res.status(500).json({ error: 'Falha ao enviar código de recuperação.' });
  }
});

app.post('/api/demands/mulher-pin/reset', async (req, res) => {
  const decoded = await verifyBearerToken(req);
  const access = await resolveAdminAccess(db, decoded);
  if (!decoded || !access.isAdmin || !access.canAccessCambluMulher) {
    res.status(403).json({ error: 'Acesso restrito às diretoras autorizadas para o CAMBLU Mulher.' });
    return;
  }

  const lockKey = `mulherPinResetLock_${decoded.uid}`;
  const lockStatus = await getPinLockStatus(lockKey);
  if (lockStatus.locked) {
    res.status(429).json({
      error: `Muitas tentativas inválidas de código de recuperação. Aguarde ${lockStatus.retryMinutes} minuto(s).`,
    });
    return;
  }

  const { recoveryCode, newPin } = req.body as { recoveryCode?: string; newPin?: string };
  const cleanCode = String(recoveryCode || '').trim();
  const cleanPin = String(newPin || '').trim();

  if (!/^\d{6}$/.test(cleanCode) || !/^\d{6}$/.test(cleanPin)) {
    res.status(400).json({ error: 'Informe o código de 6 dígitos enviado por e-mail e o novo PIN de 6 dígitos.' });
    return;
  }

  try {
    const ref = db.collection('systemSecrets').doc('cambluMulherPin');
    const snap = await ref.get();
    const data = snap.exists ? snap.data() : null;
    if (!data?.recoveryCodeHash || !data?.recoveryExpiresAt) {
      res.status(400).json({ error: 'Nenhuma recuperação ativa. Solicite um novo código para o seu e-mail autorizado.' });
      return;
    }

    if (
      typeof data.recoveryRequestedForEmail === 'string' &&
      data.recoveryRequestedForEmail.toLowerCase() !== access.email
    ) {
      res.status(403).json({
        error: `O código ativo foi enviado para ${data.recoveryRequestedForEmail}. Solicite um código na sua conta.`,
      });
      return;
    }

    if (new Date(String(data.recoveryExpiresAt)).getTime() < Date.now()) {
      res.status(400).json({ error: 'Código de recuperação expirado. Solicite um novo código.' });
      return;
    }

    if (!verifyMulherPinHash(cleanCode, data.recoveryCodeHash).valid) {
      await recordPinFailure(lockKey);
      res.status(403).json({ error: 'Código de recuperação inválido.' });
      return;
    }

    await clearPinFailures(lockKey);
    await clearPinFailures(`mulherPinLock_${decoded.uid}`);
    await ref.set(
      {
        pinHash: hashMulherPinServer(cleanPin),
        updatedAt: new Date().toISOString(),
        recoveryCodeHash: FieldValue.delete(),
        recoveryExpiresAt: FieldValue.delete(),
        recoveryRequestedForEmail: FieldValue.delete(),
      },
      { merge: true },
    );

    const signingKey = await getMulherSigningKeyHex();
    const unlockToken = createMulherUnlockToken(decoded.uid, signingKey);
    res.json({ ok: true, configured: true, unlockToken });
  } catch (err) {
    console.error('[CAMBLU-API] Erro em POST /api/demands/mulher-pin/reset', err);
    res.status(500).json({ error: 'Não foi possível redefinir o PIN.' });
  }
});

// Geração assistida por IA da síntese do processo, autos e resolução com anonimização [REDACTED] para o Diário Oficial
app.post('/api/demands/redact-ai', async (req, res) => {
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

  const { subject, demandText, resolutionText, events, knownNames } = req.body as {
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
            ? ev.requestedItems.slice(0, 12).map((item) => String(item || '').trim().slice(0, 240)).filter(Boolean)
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
        .filter((n) => n.length >= 3 && n.toLowerCase() !== 'solicitante' && n.toLowerCase() !== 'solicitante (anônimo)'),
    ),
  ).slice(0, 20);

  const eventsSummaryFallback = cleanEvents
    .map((ev) => `#${ev.sequence} (${ev.title || ev.type}): ${ev.message}`.trim())
    .join(' | ');
  const fallbackDemand = [cleanSubject ? `Assunto: ${cleanSubject}.` : '', cleanDemand, eventsSummaryFallback ? `Autos: ${eventsSummaryFallback}` : '']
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
      knownList.length > 0 ? `Nomes/e-mails conhecidos de participantes para ocultar obrigatoriamente com [REDACTED]: ${knownList.join(', ')}` : '',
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
      model: 'gemini-flash-lite-latest',
      auth: getServerGeminiAuth(),
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      },
    });

    const rawText = (payload.candidates?.[0]?.content?.parts || [])
      .map((p) => p.text || '')
      .join('')
      .trim();
    const parsed = JSON.parse(rawText) as {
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

app.use((err: unknown, _req: Request, res: Response, next: express.NextFunction) => {
  if (!err) {
    next();
    return;
  }
  const statusErr = err as { status?: number; type?: string; message?: string };
  if (statusErr.type === 'entity.too.large' || statusErr.status === 413) {
    res.status(413).json({ error: 'Payload excede o limite máximo permitido para este endpoint.' });
    return;
  }
  console.error('[CAMBLU-API] Erro inesperado no pipeline Express', {
    message: statusErr.message || String(err),
  });
  if (!res.headersSent) {
    res.status(statusErr.status && statusErr.status >= 400 ? statusErr.status : 500).json({
      error: statusErr.message || 'Erro interno no servidor.',
    });
  }
});

export const api = onRequest(
  {
    region: 'southamerica-east1',
    timeoutSeconds: 180,
    secrets: [stripeRestrictedKey, stripeWebhookSecret, smtpPass, resendApiKey],
  },
  app,
);

const INDEX_HTML_CACHE_TTL_MS = 60_000;
const indexHtmlCache = new Map<string, { html: string; fetchedAt: number }>();

async function getCachedIndexHtml(siteOrigin: string): Promise<string> {
  const cached = indexHtmlCache.get(siteOrigin);
  if (cached && Date.now() - cached.fetchedAt < INDEX_HTML_CACHE_TTL_MS && cached.html) {
    return cached.html;
  }
  try {
    const upstream = await fetch(`${siteOrigin}/index.html`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (upstream.ok) {
      const html = await upstream.text();
      if (html) {
        indexHtmlCache.set(siteOrigin, { html, fetchedAt: Date.now() });
        return html;
      }
    }
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao buscar index.html para OpenGraph/SEO', {
      origin: 'functions -> handleSocialPreviewRequest -> fetch',
      siteOrigin,
      message: (err as Error)?.message,
    });
  }
  return cached?.html || '';
}

async function resolveDynamicSocialMeta(path: string, siteOrigin: string): Promise<SeoMetaPayload> {
  const normalizedPath = normalizePathname(path);

  const eventMatch = normalizedPath.match(/^\/eventos\/([^/]+)$/);
  if (eventMatch?.[1]) {
    const rawSlug = decodeURIComponent(eventMatch[1]).trim();
    if (rawSlug) {
      const snap = await db.collection('events').where('slug', '==', rawSlug).limit(1).get();
      let evData = snap.empty ? null : snap.docs[0].data();
      if (!evData) {
        const docSnap = await db.collection('events').doc(rawSlug).get();
        if (docSnap.exists) evData = docSnap.data() || null;
      }
      if (evData && evData.published === true) {
        return buildEventSeoMeta(evData, rawSlug, siteOrigin);
      }
    }
    return {
      ...resolveStaticRouteSeo('/eventos', siteOrigin),
      canonicalUrl: `${siteOrigin}${normalizedPath}`,
    };
  }

  const productMatch = normalizedPath.match(/^\/lojinha\/([^/]+)$/);
  if (productMatch?.[1]) {
    const rawSlug = decodeURIComponent(productMatch[1]).trim();
    if (rawSlug) {
      const snap = await db.collection('products').where('slug', '==', rawSlug).limit(1).get();
      let productData = snap.empty ? null : snap.docs[0].data();
      if (!productData) {
        const docSnap = await db.collection('products').doc(rawSlug).get();
        if (docSnap.exists) productData = docSnap.data() || null;
      }
      if (productData && productData.active !== false) {
        return buildProductSeoMeta(productData, rawSlug, siteOrigin);
      }
    }
    return {
      ...resolveStaticRouteSeo('/lojinha', siteOrigin),
      canonicalUrl: `${siteOrigin}${normalizedPath}`,
    };
  }

  return resolveStaticRouteSeo(normalizedPath, siteOrigin);
}

async function handleSocialPreviewRequest(
  req: { path: string; headers: Record<string, string | string[] | undefined> },
  res: {
    set(field: string, value: string): unknown;
    status(code: number): { send(body: string): unknown };
  },
) {
  const siteOrigin = resolveSiteOrigin(req);
  const targetPath = normalizePathname(req.path || '/');
  let meta = resolveStaticRouteSeo(targetPath, siteOrigin);

  try {
    meta = await resolveDynamicSocialMeta(targetPath, siteOrigin);
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao resolver metadados dinâmicos SEO/OG; usando estáticos', {
      origin: 'functions -> handleSocialPreviewRequest',
      path: targetPath,
      message: (err as Error)?.message,
    });
  }

  const indexHtml = await getCachedIndexHtml(siteOrigin);
  const renderedHtml = injectSeoIntoHtml(indexHtml, meta);
  const cacheControl = meta.robots.startsWith('noindex')
    ? 'private, no-store'
    : 'public, max-age=120, s-maxage=300';

  res.set('Cache-Control', cacheControl);
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.status(200).send(renderedHtml);
}

/**
 * Funções SSR leves para injeção dinâmica de OpenGraph, Twitter Cards e JSON-LD
 * nos links compartilhados de `/eventos/:slug` e `/lojinha/:slug`.
 */
export const eventSocialPreview = onRequest({ region: 'southamerica-east1' }, handleSocialPreviewRequest);
export const socialPreview = onRequest({ region: 'southamerica-east1' }, handleSocialPreviewRequest);
