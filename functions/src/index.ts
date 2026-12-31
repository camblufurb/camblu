import { randomBytes } from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { defineSecret } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import Stripe from 'stripe';
import { createCatalogStorageRouter } from './catalogStorage.js';
import { createCertificatesRouter } from './certificatesRoutes.js';
import { createCheckoutAndTicketsRouter } from './checkoutAndTicketsRoutes.js';
import { createClubAndPublicRouter } from './clubAndPublicRoutes.js';
import { createDemandsAdminRouter } from './demandsAdminRoutes.js';
import { createDemandsPublicRouter } from './demandsPublicRoutes.js';
import {
  DEFAULT_NOREPLY_FROM,
  sendTransactionalEmail,
  sendTransactionalEmailBestEffort,
  type SendTransactionalEmailParams,
} from './emailService.js';
import type { GeminiAuthInput } from './geminiClient.js';
import { fetchCambluGoogleCalendarEvents } from './googleCalendar.js';
import { createGovernanceRouter, PRIMARY_ADMIN_EMAIL } from './governance.js';
import { createMinutesRouter } from './minutesRoutes.js';
import { createMulherPinRouter } from './mulherPinRoutes.js';
import { createProfileRouter } from './profileRoutes.js';
import {
  createApiBaselineRateLimiter,
  createFirestoreRateLimiter,
  createPublicReadRateLimiter,
} from './rateLimiters.js';
import {
  AppHttpError,
  installAsyncErrorWrapper,
  isAllowedCorsOrigin,
  parseSafeEnrollmentPdfUrl,
  securityHeadersMiddleware,
} from './securityHelpers.js';
import { createShopRouter } from './shopRoutes.js';
import { createSocialPreviewHandler } from './socialPreview.js';
import { createStripeWebhookHandler } from './stripeWebhookRoutes.js';
import { createTransparencyRouter } from './transparencyRoutes.js';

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

const enforceRateLimit = createFirestoreRateLimiter(db);

let cachedMulherSigningKey: string | null = null;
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

function isSafeEnrollmentPdfUrl(url: unknown, uid: string): string | undefined {
  return parseSafeEnrollmentPdfUrl(url, uid, STORAGE_BUCKET)?.url;
}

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

function getServerGeminiAuth(): GeminiAuthInput {
  return {
    mode: 'vertex-adc',
    projectId: process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'camblu',
  };
}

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

const app = installAsyncErrorWrapper(express());
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(securityHeadersMiddleware);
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
app.use((req: Request, res: Response, next: NextFunction) => {
  const startedAt = Date.now();
  console.info(`[CAMBLU-API] -> ${req.method} ${req.path}`);
  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    const logFn = res.statusCode >= 500 ? console.error : res.statusCode >= 400 ? console.warn : console.info;
    logFn(`[CAMBLU-API] <- ${req.method} ${req.path} status=${res.statusCode} (${durationMs}ms)`);
  });
  next();
});

// Webhook assinado do Stripe registrado ANTES de express.json() para preservar req.rawBody
app.post(
  '/api/stripe/webhook',
  createStripeWebhookHandler({
    db,
    getStripeClient,
    getWebhookSecret: () => stripeWebhookSecret.value(),
  }),
);

// Rate limiting global pré-autenticação em memória para toda a superfície HTTP da API
app.use('/api', createApiBaselineRateLimiter());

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

// Express 5 deixa req.body como undefined quando não há payload JSON; garante objeto vazio seguro para handlers
app.use((req, _res, next) => {
  if (req.body === undefined && req.path !== '/api/stripe/webhook') {
    req.body = {};
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'camblu-api' });
});

app.get('/api/calendar/google-events', createPublicReadRateLimiter(), async (_req, res) => {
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
  createCertificatesRouter({
    db,
    storageAdmin,
    storageBucket: STORAGE_BUCKET,
    verifyBearerToken,
    enforceRateLimit,
  }),
);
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
app.use(
  '/api',
  createTransparencyRouter({
    db,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
  }),
);
app.use(
  '/api',
  createShopRouter({
    db,
    storageAdmin,
    storageBucket: STORAGE_BUCKET,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
  }),
);
app.use(
  createClubAndPublicRouter({
    db,
    storageAdmin,
    storageBucket: STORAGE_BUCKET,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
    resolveSiteOrigin,
  }),
);
app.use(
  '/api',
  createCheckoutAndTicketsRouter({
    db,
    verifyBearerToken,
    enforceRateLimit,
    getStripeClient,
    resolveSiteOrigin,
  }),
);
app.use(
  '/api',
  createMulherPinRouter({
    db,
    verifyBearerToken,
    enforceRateLimit,
    getMulherSigningKeyHex,
    sendDemandEmail,
  }),
);
app.use(
  '/api',
  createDemandsPublicRouter({
    db,
    storageAdmin,
    storageBucket: STORAGE_BUCKET,
    verifyBearerToken,
    enforceRateLimit,
    getMulherSigningKeyHex,
    resolveSiteOrigin,
    sendDemandEmail,
    sendEmailBestEffort,
  }),
);
app.use(
  '/api',
  createDemandsAdminRouter({
    db,
    verifyBearerToken,
    enforceRateLimit,
    getServerGeminiAuth,
    getMulherSigningKeyHex,
    resolveSiteOrigin,
    sendEmailBestEffort,
  }),
);

// Middleware global de erro: preserva mensagens controladas 4xx e oculta detalhes internos em 5xx
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (!err) {
    next();
    return;
  }
  const statusErr = err as { status?: number; type?: string; message?: string };
  if (statusErr.type === 'entity.too.large' || statusErr.status === 413) {
    res.status(413).json({ error: 'Payload excede o limite máximo permitido para este endpoint.' });
    return;
  }
  if (statusErr.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Payload JSON malformado.' });
    return;
  }
  console.error('[CAMBLU-API] Erro inesperado no pipeline Express', {
    message: statusErr.message || String(err),
  });
  if (!res.headersSent) {
    const isControlledClientError =
      err instanceof AppHttpError ||
      (typeof statusErr.status === 'number' && statusErr.status >= 400 && statusErr.status < 500);
    const httpStatus = isControlledClientError ? statusErr.status || 400 : 500;
    const safeMessage = isControlledClientError
      ? statusErr.message || 'Requisição inválida.'
      : 'Erro interno no servidor.';
    res.status(httpStatus).json({ error: safeMessage });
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

const handleSocialPreviewRequest = createSocialPreviewHandler({
  db,
  resolveSiteOrigin,
});

export const eventSocialPreview = onRequest({ region: 'southamerica-east1' }, handleSocialPreviewRequest);
export const socialPreview = onRequest({ region: 'southamerica-east1' }, handleSocialPreviewRequest);
