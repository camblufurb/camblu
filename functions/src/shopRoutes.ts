import { Router, type Request, type Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import { listAiReferenceFiles, loadAiReferenceInlinePayload } from './aiRefStorage.js';
import { generateEnergyCanTextureWithNanoBanana } from './energyTextureGenerator.js';
import type { GeminiAuthInput } from './geminiClient.js';
import { resolveAdminAccess } from './governance.js';
import { generateProductDescriptionWithFlashLite } from './productDescriptionGenerator.js';
import {
  generateProductImagesWithNanoBanana,
  type InlineImagePayload,
  type ProductAiShotRequest,
} from './productImageGenerator.js';
import {
  createAdminRouteRateLimiter,
  createAiHeavyRouteRateLimiter,
  createPublicReadRateLimiter,
  type EnforceRateLimitFn,
} from './rateLimiters.js';
import { extractSafeProductStoragePath, installAsyncErrorWrapper } from './securityHelpers.js';

const ALLOWED_PRODUCT_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_INLINE_IMAGE_BYTES = 5_000_000;

function inferMimeFromStoragePath(storagePath: string, rawContentType?: string): string {
  const cleanCt = (rawContentType || '').split(';')[0].trim().toLowerCase();
  if (ALLOWED_PRODUCT_IMAGE_MIMES.has(cleanCt)) return cleanCt;
  const lower = storagePath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

/**
 * Resolve imagens base de produto diretamente pelo Firebase Admin Storage SDK a partir do `storagePath`
 * validado da URL oficial do bucket, eliminando completamente qualquer requisição HTTP `fetch(url)` externa (SSRF).
 */
export async function resolveInlineProductImagesFromStorage(params: {
  storageAdmin: Storage;
  storageBucket: string;
  productImages?: InlineImagePayload[];
  productImageUrls?: string[];
}): Promise<InlineImagePayload[]> {
  const { storageAdmin, storageBucket, productImages, productImageUrls } = params;
  const inlineProducts: InlineImagePayload[] = Array.isArray(productImages)
    ? productImages.slice(0, 4)
    : [];

  if (inlineProducts.length < 4 && Array.isArray(productImageUrls)) {
    const remainingSlots = 4 - inlineProducts.length;
    const safePaths = productImageUrls
      .map((u) => extractSafeProductStoragePath(u, storageBucket))
      .filter((p): p is string => Boolean(p))
      .slice(0, remainingSlots);

    if (safePaths.length > 0) {
      const bucket = storageAdmin.bucket(storageBucket);
      for (const objectPath of safePaths) {
        try {
          const file = bucket.file(objectPath);
          const [metadata] = await file.getMetadata();
          const byteSize = Number(metadata?.size || 0);
          if (byteSize <= 0 || byteSize > MAX_INLINE_IMAGE_BYTES) continue;
          const ct = inferMimeFromStoragePath(
            objectPath,
            typeof metadata?.contentType === 'string' ? metadata.contentType : undefined,
          );
          if (!ALLOWED_PRODUCT_IMAGE_MIMES.has(ct)) continue;
          const [buf] = await file.download();
          if (buf.length > 0 && buf.length <= MAX_INLINE_IMAGE_BYTES) {
            inlineProducts.push({ mimeType: ct, data: buf.toString('base64') });
          }
        } catch {
          // Ignora arquivo ausente ou inacessível no bucket
        }
      }
    }
  }

  return inlineProducts;
}

export function createShopRouter(deps: {
  db: Firestore;
  storageAdmin: Storage;
  storageBucket: string;
  verifyBearerToken: (req: Request) => Promise<DecodedIdToken | null>;
  enforceRateLimit: EnforceRateLimitFn;
  getServerGeminiAuth: () => GeminiAuthInput;
}): Router {
  const { db, storageAdmin, storageBucket, verifyBearerToken, enforceRateLimit, getServerGeminiAuth } = deps;
  const router = installAsyncErrorWrapper(Router());
  const publicReadLimiter = createPublicReadRateLimiter();
  const adminLimiter = createAdminRouteRateLimiter();
  const aiHeavyLimiter = createAiHeavyRouteRateLimiter();

  router.get('/shop/hero-ranking', publicReadLimiter, async (_req: Request, res: Response) => {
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

  router.get('/shop/ai-refs', adminLimiter, async (req: Request, res: Response) => {
    const decoded = await verifyBearerToken(req);
    const access = await resolveAdminAccess(db, decoded);
    if (!access.isAdmin) {
      res.status(403).json({ error: 'Apenas a diretoria autorizada pode listar as referências de IA.' });
      return;
    }
    try {
      const refs = await listAiReferenceFiles(storageAdmin, storageBucket);
      res.json({ ok: true, refs });
    } catch (err) {
      console.error('[CAMBLU-API] Erro em GET /api/shop/ai-refs', {
        origin: 'functions -> /api/shop/ai-refs',
        message: (err as Error)?.message,
      });
      res.status(500).json({ error: 'Não foi possível listar as fotos de referência do campus no Storage.' });
    }
  });

  router.post('/shop/generate-images', aiHeavyLimiter, async (req: Request, res: Response) => {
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
      productName?: string;
      productImages?: InlineImagePayload[];
      productImageUrls?: string[];
      shots?: ProductAiShotRequest[];
    };

    if (!Array.isArray(body.shots) || body.shots.length === 0 || body.shots.length > 4) {
      res.status(400).json({ error: 'Solicite entre 1 e 4 variações de imagem por geração.' });
      return;
    }

    try {
      const inlineProducts = await resolveInlineProductImagesFromStorage({
        storageAdmin,
        storageBucket,
        productImages: body.productImages,
        productImageUrls: body.productImageUrls,
      });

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
              storageBucket,
              rawShot.referenceStoragePath,
            );
            refCache.set(rawShot.referenceStoragePath, loaded);
          }
          resolvedShots.push({ ...rawShot, referenceImage: loaded });
        } else {
          resolvedShots.push(rawShot);
        }
      }

      const productName =
        typeof body.productName === 'string' && body.productName.trim()
          ? body.productName.trim().slice(0, 140)
          : undefined;

      const result = await generateProductImagesWithNanoBanana({
        productName,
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
        error: 'Não foi possível gerar as imagens do produto com IA no momento.',
      });
    }
  });

  router.post(
    '/shop/energy-pack/generate-can-texture',
    aiHeavyLimiter,
    async (req: Request, res: Response) => {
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
        const inlineImages = await resolveInlineProductImagesFromStorage({
          storageAdmin,
          storageBucket,
          productImages: body.image ? [body.image] : undefined,
          productImageUrls: body.imageUrl ? [body.imageUrl] : undefined,
        });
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
          error: 'Não foi possível transformar a imagem 2D em textura 3D no momento.',
        });
      }
    },
  );

  router.post('/shop/generate-description', aiHeavyLimiter, async (req: Request, res: Response) => {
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
      const inlineProducts = await resolveInlineProductImagesFromStorage({
        storageAdmin,
        storageBucket,
        productImages: body.productImages,
        productImageUrls: body.productImageUrls,
      });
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
        error: 'Não foi possível gerar a descrição do produto com IA no momento.',
      });
    }
  });

  return router;
}
