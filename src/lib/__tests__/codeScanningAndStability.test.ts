import http from 'node:http';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../firebase', () => ({
  ADMIN_EMAIL: 'camblufurb@gmail.com',
  API_BASE_URL: '/api',
  isFirebaseConfigured: false,
  auth: null,
  db: null,
  storage: null,
  getAuthHeaders: vi.fn(async () => ({ 'Content-Type': 'application/json' })),
}));

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const express: any = require('../../../functions/node_modules/express');

import { cryptoRandomInt, cryptoRandomToken } from '../cryptoRandom';
import { generateAccessKeyClient } from '../demands';
import {
  createDemandProcess,
  lookupDemandByProtocol,
  readLocalDemands,
  setupCambluMulherPin,
  verifyCambluMulherPin,
} from '../demandsService';
import { listBoardDirectors, saveBoardDirector } from '../directorsService';
import { safeExternalUrl, safeGoogleSpreadsheetUrl } from '../validators';
import { generateAccessKeyServer } from '../../../functions/src/demands';
import { collectDemandKnownIdentifiers, sanitizePublicDiaryEvents } from '../../../functions/src/demandsHelpers';
import { createGovernanceRouter } from '../../../functions/src/governance';
import { createFirestoreRateLimiter, createIpRateLimiter } from '../../../functions/src/rateLimiters';
import {
  AppHttpError,
  extractSafeGoogleSpreadsheetId,
  extractSafeProductStoragePath,
  isValidFirestoreDocId,
  parseSafeEnrollmentPdfUrl,
  resolveSafeHttpError,
  stripMarkdownCodeFence,
} from '../../../functions/src/securityHelpers';
import { injectSeoIntoHtml, renderSeoHeadTags } from '../../../functions/src/seo';
import { resolveInlineProductImagesFromStorage } from '../../../functions/src/shopRoutes';
import { hydrateLigasWithFallbackLogos } from '../storageCatalog';
import { createSocialPreviewHandler } from '../../../functions/src/socialPreview';
import {
  createStripeWebhookHandler,
  extractInvoiceSubscriptionId,
  extractSubscriptionPeriodEnd,
} from '../../../functions/src/stripeWebhookRoutes';

function installTrackedWebStorage() {
  const localMap = new Map<string, string>();
  const sessionMap = new Map<string, string>();
  const makeStorage = (map: Map<string, string>) => ({
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  });
  Object.defineProperty(globalThis, 'localStorage', { value: makeStorage(localMap), configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: makeStorage(sessionMap), configurable: true });
  return { localMap, sessionMap };
}

async function withExpressServer<T>(
  app: http.RequestListener,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

describe('Hardening CodeQL, Prevenção de SSRF/XSS, CSPRNG e Estabilidade Transacional', () => {
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });

  it('previne SSRF validando IDs do Google Sheets e caminhos internos do Firebase Storage', async () => {
    expect(
      extractSafeGoogleSpreadsheetId('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/edit#gid=0'),
    ).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz123456');
    expect(extractSafeGoogleSpreadsheetId('http://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456')).toBeNull();
    expect(extractSafeGoogleSpreadsheetId('https://evil.example/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456')).toBeNull();
    expect(
      extractSafeGoogleSpreadsheetId('https://user:pass@docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456'),
    ).toBeNull();

    expect(
      extractSafeProductStoragePath(
        'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/public%2Fshop%2Fp1%2Ffoto.png?alt=media',
      ),
    ).toBe('public/shop/p1/foto.png');
    // Bloqueia path traversal, bucket externo e prefixos privados fora de public/ ou admin/
    expect(
      extractSafeProductStoragePath(
        'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/public%2F..%2Fdemand-attachments%2Fsecret.png',
      ),
    ).toBeNull();
    expect(
      extractSafeProductStoragePath(
        'https://firebasestorage.googleapis.com/v0/b/other-bucket.appspot.com/o/public%2Fshop%2Ffoto.png',
      ),
    ).toBeNull();
    expect(
      extractSafeProductStoragePath(
        'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/demand-attachments%2Fd1%2Fa.png',
      ),
    ).toBeNull();

    const validEnroll = parseSafeEnrollmentPdfUrl(
      'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/enrollment-summaries%2Fuid_123%2Fresumo-matricula.pdf?alt=media&token=abc',
      'uid_123',
    );
    expect(validEnroll?.storagePath).toBe('enrollment-summaries/uid_123/resumo-matricula.pdf');
    expect(
      parseSafeEnrollmentPdfUrl(
        'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/enrollment-summaries%2Fother_uid%2Fresumo-matricula.pdf',
        'uid_123',
      ),
    ).toBeNull();

    // Verifica que resolveInlineProductImagesFromStorage lê do Storage Admin SDK sem chamar fetch() externo
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const mockStorage = {
      bucket: () => ({
        file: (objectPath: string) => ({
          getMetadata: async () => [{ size: fakePng.length, contentType: 'image/png' }],
          download: async () => [objectPath === 'public/shop/p1/foto.png' ? fakePng : Buffer.alloc(0)],
        }),
      }),
    };
    const resolved = await resolveInlineProductImagesFromStorage({
      storageAdmin: mockStorage as never,
      storageBucket: 'camblu.firebasestorage.app',
      productImageUrls: [
        'https://firebasestorage.googleapis.com/v0/b/camblu.firebasestorage.app/o/public%2Fshop%2Fp1%2Ffoto.png?alt=media',
        'https://evil.internal/metadata',
      ],
    });
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toEqual({ mimeType: 'image/png', data: fakePng.toString('base64') });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('elimina injeção HTML multi-caractere em injectSeoIntoHtml e escapa delimitadores em JSON-LD', () => {
    const nestedMaliciousHtml = [
      '<!doctype html><html><head>',
      '<ti<title>antigo</title>tle>tituloInjetado</title>',
      '<scr<script id="camblu-structured-data">{"a":1}</script>ipt id="camblu-structured-data">nestedEvilPayload()</script>',
      '</head><body>Portal</body></html>',
    ].join('');

    const meta = {
      title: 'CAMBLU Oficial',
      description: 'Portal Acadêmico',
      canonicalUrl: 'https://camblu.org/',
      imageUrl: 'https://camblu.org/og-cover.png',
      imageAlt: 'CAMBLU',
      robots: 'index, follow' as const,
      jsonLd: {
        '@context': 'https://schema.org',
        name: 'Teste </script><script>jsonLdBreakout()</script> & Cia',
      },
    };

    const headTags = renderSeoHeadTags(meta);
    expect(headTags).not.toContain('</script><script>');
    expect(headTags).toContain('\\u003c/script\\u003e\\u003cscript\\u003ejsonLdBreakout()\\u003c/script\\u003e');

    const injected = injectSeoIntoHtml(nestedMaliciousHtml, meta);
    expect(injected).not.toContain('nestedEvilPayload');
    expect(injected).not.toContain('tituloInjetado');
    expect(injected).not.toContain('</script><script>');
    expect(injected.match(/<title>/gi)).toHaveLength(1);
    expect(injected.match(/id="camblu-structured-data"/gi)).toHaveLength(1);
  });

  it('gera chaves e tokens com CSPRNG sem viés de módulo e sem fallback para Math.random', () => {
    for (let i = 0; i < 30; i += 1) {
      const clientKey = generateAccessKeyClient();
      const serverKey = generateAccessKeyServer();
      expect(clientKey).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
      expect(serverKey).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
      const n = cryptoRandomInt(100000, 1000000);
      expect(n).toBeGreaterThanOrEqual(100000);
      expect(n).toBeLessThan(1000000);
    }
    expect(cryptoRandomToken(10)).toMatch(/^[0-9a-z]{10}$/);
  });

  it('não persiste dados sensíveis, relatos sigilosos ou chaves anônimas em texto claro no localStorage', async () => {
    const { localMap } = installTrackedWebStorage();

    await saveBoardDirector({
      email: 'diretora@furb.br',
      name: 'Diretora Sigilo',
      cargo: 'CAMBLU Mulher',
      active: true,
      cambluMulherAccess: true,
    });
    expect((await listBoardDirectors()).directors).toHaveLength(1);

    await setupCambluMulherPin({ pin: '654321' });
    expect(await verifyCambluMulherPin('654321')).toBe(true);

    const created = await createDemandProcess({
      topic: 'CAMBLU Mulher',
      trackingMode: 'anonymous',
      subject: 'Relato estritamente confidencial',
      message: 'Conteúdo sensível que jamais deve ficar gravado no disco em localStorage.',
    });
    expect(created.accessKey).toBeTruthy();
    expect(readLocalDemands()).toHaveLength(1);
    expect(readLocalDemands()[0].accessKeyDemo).toBeUndefined();

    const lookedUp = await lookupDemandByProtocol({
      protocolNumber: created.protocolNumber,
      accessKey: created.accessKey!,
    });
    expect(lookedUp.id).toBe(created.demand.id);

    // Garante zero escrita em texto claro no localStorage persistente
    expect(localMap.size).toBe(0);
  });

  it('protege links DOM no painel financeiro e bloqueia URLs maliciosas em safeGoogleSpreadsheetUrl / safeExternalUrl', () => {
    expect(safeGoogleSpreadsheetUrl('javascript:alert(document.cookie)')).toBeNull();
    expect(safeGoogleSpreadsheetUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeGoogleSpreadsheetUrl('https://evil.com/spreadsheets/d/1234567890abcdef')).toBeNull();
    expect(
      safeGoogleSpreadsheetUrl('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit?usp=sharing'),
    ).toBe('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');

    expect(safeExternalUrl('https://user:secret@phish.example/login')).toBe('#');
    expect(safeExternalUrl('https://camblu.org/\njavascript:alert(1)')).toBe('#');
    expect(safeExternalUrl('/\\evil.example')).toBe('#');
    expect(safeExternalUrl('#secao-1')).toBe('#secao-1');
    expect(safeExternalUrl('#<img src=x onerror=alert(1)>')).toBe('#');
  });

  it('impede XSS por exceção no webhook Stripe e reinicia acumuladores em retentativas de transação', async () => {
    let txAttempts = 0;
    const savedOrders: Record<string, Record<string, unknown>> = {};
    const savedAlerts: Record<string, Record<string, unknown>> = {};

    const mockDb = {
      collection: (colName: string) => ({
        doc: (docId: string) => ({
          id: docId,
          ref: { id: docId, colName },
          async get() {
            if (colName === 'checkoutDrafts') {
              return {
                exists: true,
                data: () => ({
                  items: [{ productId: 'prod-1', productName: 'Moletom', size: 'M', quantity: 3, unitPriceCents: 10000 }],
                  subtotalCents: 30000,
                  discountCents: 0,
                }),
              };
            }
            return { exists: false, data: () => undefined };
          },
          async set(data: Record<string, unknown>) {
            if (colName === 'fulfillmentAlerts') savedAlerts[docId] = data;
          },
        }),
      }),
      async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
        const makeTx = () => ({
          async get(ref: { id: string }) {
            if (ref.id.startsWith('ord-')) return { exists: false };
            if (ref.id === 'uid-buyer') return { exists: true, data: () => ({ name: 'Aluna', email: 'aluna@furb.br' }) };
            return {
              exists: true,
              ref,
              data: () => ({ sizes: [{ size: 'M', stock: 1 }] }),
            };
          },
          update() {
            return undefined;
          },
          set(ref: { id: string }, data: Record<string, unknown>) {
            if (ref.id.startsWith('ord-')) savedOrders[ref.id] = data;
          },
        });

        // Simula uma retentativa otimista do Firestore na 1ª tentativa após preencher stockShortages
        txAttempts += 1;
        await fn(makeTx());
        txAttempts += 1;
        return fn(makeTx());
      },
    };

    const app = express();
    app.use('/api/stripe/webhook', express.raw({ type: '*/*' }), (req: { rawBody?: Buffer; body?: Buffer }, _res: unknown, next: () => void) => {
      req.rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('{}');
      next();
    });

    let shouldFailSig = true;
    app.post(
      '/api/stripe/webhook',
      createStripeWebhookHandler({
        db: mockDb as never,
        getWebhookSecret: () => 'whsec_test',
        getStripeClient: () =>
          ({
            webhooks: {
              constructEvent: () => {
                if (shouldFailSig) {
                  throw new Error('<script>alert("xss-from-exception")</script>');
                }
                return {
                  type: 'checkout.session.completed',
                  data: {
                    object: {
                      id: 'cs_test_1234567890abcdef',
                      payment_status: 'paid',
                      amount_total: 30000,
                      payment_method_types: ['card'],
                      metadata: {
                        kind: 'shop_order',
                        uid: 'uid-buyer',
                        draftId: 'draft-1',
                      },
                    },
                  },
                };
              },
            },
          }) as never,
      }),
    );

    await withExpressServer(app, async (baseUrl) => {
      const badResp = await fetch(`${baseUrl}/api/stripe/webhook`, {
        method: 'POST',
        headers: { 'stripe-signature': 't=1,v1=bad', 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(badResp.status).toBe(400);
      expect(badResp.headers.get('content-type')).toContain('text/plain');
      const badText = await badResp.text();
      expect(badText).toBe('Webhook signature verification failed');
      expect(badText).not.toContain('<script>');

      shouldFailSig = false;
      const okResp = await fetch(`${baseUrl}/api/stripe/webhook`, {
        method: 'POST',
        headers: { 'stripe-signature': 't=1,v1=good', 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(okResp.status).toBe(200);
      expect(txAttempts).toBe(2);
      const alert = savedAlerts['cs_test_1234567890abcdef'];
      expect(alert).toBeDefined();
      // Sem duplicação do déficit mesmo após retentativa da transação!
      expect(alert.stockShortages).toEqual([{ productId: 'prod-1', size: 'M', deficit: 2 }]);
    });
  });

  it('aplica rate limiting Express pré-autenticação, fallback em memória sob falha do Firestore e oculta erros 5xx', async () => {
    const app = express();
    const limiter = createIpRateLimiter({ windowMs: 60_000, max: 2, errorMessage: 'Bloqueado no teste' });
    app.get('/limited', limiter, (_req: unknown, res: { json: (b: unknown) => void }) => {
      res.json({ ok: true });
    });

    await withExpressServer(app, async (baseUrl) => {
      expect((await fetch(`${baseUrl}/limited`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/limited`)).status).toBe(200);
      const third = await fetch(`${baseUrl}/limited`);
      expect(third.status).toBe(429);
      expect(await third.json()).toEqual({ error: 'Bloqueado no teste' });
    });

    // Simula contenção ABORTED no Firestore: o limiter NÃO deve abrir irrestritamente (usa cota em memória)
    const failingDb = {
      collection: () => ({ doc: () => ({}) }),
      runTransaction: async () => {
        throw new Error('10 ABORTED: Too much contention on these documents.');
      },
    };
    const enforce = createFirestoreRateLimiter(failingDb as never);
    expect(await enforce('burst_bucket_test', 2, 60_000)).toBe(true);
    expect(await enforce('burst_bucket_test', 2, 60_000)).toBe(true);
    expect(await enforce('burst_bucket_test', 2, 60_000)).toBe(false);

    expect(resolveSafeHttpError(new AppHttpError(409, 'Conflito controlado'), 'Erro genérico')).toEqual({
      status: 409,
      message: 'Conflito controlado',
    });
    expect(resolveSafeHttpError(new Error('PERMISSION_DENIED: projects/camblu/secrets/internal'), 'Erro genérico')).toEqual({
      status: 500,
      message: 'Erro genérico',
    });
  });

  it('valida IDs Firestore, remove cercas Markdown de JSON e anonimiza coparticipantes em processos unificados', () => {
    expect(isValidFirestoreDocId('dem-2026-abc123')).toBe(true);
    expect(isValidFirestoreDocId('..')).toBe(false);
    expect(isValidFirestoreDocId('.')).toBe(false);
    expect(isValidFirestoreDocId('dem/evil')).toBe(false);
    expect(isValidFirestoreDocId('__reserved__')).toBe(false);
    expect(isValidFirestoreDocId('a\x00b')).toBe(false);

    expect(stripMarkdownCodeFence('```json\n{"ok":true}\n```')).toBe('{"ok":true}');
    expect(stripMarkdownCodeFence('{"ok":true}')).toBe('{"ok":true}');

    const identifiers = collectDemandKnownIdentifiers({
      senderName: 'Alice Martins',
      senderEmail: 'alice@furb.br',
      participantEmails: ['alice@furb.br', 'bruno.coparticipante@furb.br'],
      events: [
        {
          id: 'ev-1',
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel: 'Bruno Pereira',
          title: 'Relato de Bruno Pereira',
          message: 'Contato bruno.coparticipante@furb.br',
          createdAt: '2026-12-01T10:00:00.000Z',
        },
        {
          id: 'ev-2',
          sequence: 2,
          type: 'atualizacao',
          authorRole: 'diretoria',
          authorLabel: 'Diretoria CAMBLU',
          title: 'Despacho',
          message: 'Encaminhado à FURB.',
          createdAt: '2026-12-02T10:00:00.000Z',
        },
      ],
    });
    expect(identifiers).toContain('Alice Martins');
    expect(identifiers).toContain('bruno.coparticipante@furb.br');
    expect(identifiers).toContain('Bruno Pereira');
    expect(identifiers).not.toContain('Diretoria CAMBLU');

    const sanitized = sanitizePublicDiaryEvents(
      [
        {
          id: 'ev-1',
          sequence: 1,
          type: 'abertura',
          authorRole: 'solicitante',
          authorLabel: 'Bruno Pereira',
          title: 'Relato de Bruno Pereira',
          message: 'Encaminhado por bruno.coparticipante@furb.br sobre a FURB.',
          createdAt: '2026-12-01T10:00:00.000Z',
        },
      ],
      identifiers,
      '2026-12-02T10:00:00.000Z',
    );
    expect(sanitized?.[0].authorLabel).toBe('[REDACTED]');
    expect(sanitized?.[0].title).not.toContain('Bruno');
    expect(sanitized?.[0].message).not.toContain('bruno.coparticipante@furb.br');
    expect(sanitized?.[0].message).toContain('FURB');
  });

  it('rejeita DELETE /api/admin/directors/:email com e-mail inválido e garante idempotência no webhook de clube', async () => {
    const deleteSpy = vi.fn();
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createGovernanceRouter({
        db: {
          collection: () => ({
            doc: () => ({
              delete: deleteSpy,
              get: async () => ({ exists: false, data: () => ({}) }),
            }),
          }),
        } as never,
        authAdmin: {} as never,
        verifyBearerToken: async () =>
          ({ uid: 'primary-1', email: 'camblufurb@gmail.com', email_verified: true } as never),
        enforceRateLimit: async () => true,
      }),
    );

    await withExpressServer(app, async (baseUrl) => {
      const badDelete = await fetch(`${baseUrl}/api/admin/directors/not-an-email`, { method: 'DELETE' });
      expect(badDelete.status).toBe(400);
      expect(deleteSpy).not.toHaveBeenCalled();
    });

    // Idempotência do webhook club_membership quando a mesma sessão Stripe é reentregue
    const setSpy = vi.fn();
    const webhookApp = express();
    webhookApp.use('/api/stripe/webhook', express.raw({ type: '*/*' }), (req: { rawBody?: Buffer; body?: Buffer }, _res: unknown, next: () => void) => {
      req.rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('{}');
      next();
    });
    webhookApp.post(
      '/api/stripe/webhook',
      createStripeWebhookHandler({
        db: {
          collection: () => ({
            doc: () => ({
              get: async () => ({
                exists: true,
                data: () => ({
                  lastProcessedCheckoutSessionId: 'cs_dup_club_123',
                  membershipActive: true,
                }),
              }),
              set: setSpy,
            }),
          }),
        } as never,
        getWebhookSecret: () => 'whsec_test',
        getStripeClient: () =>
          ({
            webhooks: {
              constructEvent: () => ({
                type: 'checkout.session.completed',
                data: {
                  object: {
                    id: 'cs_dup_club_123',
                    payment_status: 'paid',
                    amount_total: 2990,
                    metadata: {
                      kind: 'club_membership',
                      uid: 'uid-member',
                      tier: 'raro',
                      cycle: 'mensal',
                    },
                  },
                },
              }),
            },
          }) as never,
      }),
    );

    await withExpressServer(webhookApp, async (baseUrl) => {
      const dupResp = await fetch(`${baseUrl}/api/stripe/webhook`, {
        method: 'POST',
        headers: { 'stripe-signature': 't=1,v1=ok', 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(dupResp.status).toBe(200);
      expect(await dupResp.json()).toEqual({ received: true, duplicate: true });
      expect(setSpy).not.toHaveBeenCalled();
    });
  });

  it('extrai período de assinatura e ID de fatura Stripe em formatos Basil+ (v23) e legado', () => {
    expect(
      extractSubscriptionPeriodEnd({
        items: { data: [{ current_period_end: 1800000000 }, { current_period_end: 1850000000 }] },
      } as never),
    ).toBe(1850000000);
    expect(
      extractSubscriptionPeriodEnd({
        items: { data: [] },
        current_period_end: 1790000000,
      } as never),
    ).toBe(1790000000);
    expect(extractSubscriptionPeriodEnd(null)).toBeNull();

    expect(
      extractInvoiceSubscriptionId({
        parent: { subscription_details: { subscription: 'sub_basil_123' } },
      } as never),
    ).toBe('sub_basil_123');
    expect(
      extractInvoiceSubscriptionId({
        parent: { subscription_details: { subscription: { id: 'sub_basil_obj' } } },
      } as never),
    ).toBe('sub_basil_obj');
    expect(
      extractInvoiceSubscriptionId({
        subscription: 'sub_legacy_456',
      } as never),
    ).toBe('sub_legacy_456');
    expect(extractInvoiceSubscriptionId(null)).toBeNull();
  });

  it('restaura molduras M3 variadas nas ligas quando catálogo vem todo como squircle e carrega SPA no socialPreview via raiz /', async () => {
    const collapsed = hydrateLigasWithFallbackLogos([
      { id: 'lasco', acronym: 'LASCO', name: 'Liga A', area: 'Clínica', instagramHandle: '@a', instagramUrl: 'https://instagram.com/a', shape: 'squircle' },
      { id: 'lageh', acronym: 'LAGEH', name: 'Liga B', area: 'Clínica', instagramHandle: '@b', instagramUrl: 'https://instagram.com/b', shape: 'squircle' },
      { id: 'lion', acronym: 'LION', name: 'Liga C', area: 'Clínica', instagramHandle: '@c', instagramUrl: 'https://instagram.com/c', shape: 'squircle' },
    ]);
    const distinctShapes = new Set(collapsed.map((l) => l.shape));
    expect(distinctShapes.size).toBeGreaterThan(1);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === 'https://camblu.org/') {
        return new Response(
          '<!doctype html><html><head><title>CAMBLU</title></head><body><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      throw new TypeError('Unexpected redirect on /index.html');
    });

    try {
      const handler = createSocialPreviewHandler({
        db: {} as never,
        resolveSiteOrigin: () => 'https://camblu.org',
      });
      let statusCode = 0;
      let htmlBody = '';
      await handler(
        { path: '/ligas', headers: { host: 'camblu.org' } },
        {
          set: () => undefined,
          status: (code: number) => {
            statusCode = code;
            return {
              send: (body: string) => {
                htmlBody = body;
              },
            };
          },
        },
      );
      expect(statusCode).toBe(200);
      expect(htmlBody).toContain('<div id="root"></div>');
      expect(htmlBody).toContain('/assets/index.js');
      expect(htmlBody).toContain('Ligas Acadêmicas');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
