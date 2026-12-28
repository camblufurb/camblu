import type { Firestore } from 'firebase-admin/firestore';
import {
  buildEventSeoMeta,
  buildProductSeoMeta,
  injectSeoIntoHtml,
  normalizePathname,
  resolveStaticRouteSeo,
  type SeoMetaPayload,
} from './seo.js';

const INDEX_HTML_CACHE_TTL_MS = 60_000;
const indexHtmlCache = new Map<string, { html: string; fetchedAt: number }>();

async function getCachedIndexHtml(siteOrigin: string): Promise<string> {
  const cached = indexHtmlCache.get(siteOrigin);
  if (cached && Date.now() - cached.fetchedAt < INDEX_HTML_CACHE_TTL_MS && cached.html) {
    return cached.html;
  }
  // Com `cleanUrls: true` no Firebase Hosting, `/index.html` retorna 301 para `/`.
  // Buscar `${siteOrigin}/` diretamente obtém o `dist/index.html` estático com 200 OK e sem redirecionamentos.
  const candidates = [`${siteOrigin}/`, `${siteOrigin}/index.html`];
  for (const url of candidates) {
    try {
      const upstream = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      if (upstream.ok) {
        const html = await upstream.text();
        if (html && html.length <= 2_000_000 && html.includes('<div id="root">')) {
          indexHtmlCache.set(siteOrigin, { html, fetchedAt: Date.now() });
          return html;
        }
      }
    } catch (err) {
      console.warn('[CAMBLU-API] Falha ao buscar shell HTML para OpenGraph/SEO', {
        origin: 'functions -> handleSocialPreviewRequest -> fetch',
        url,
        message: (err as Error)?.message,
      });
    }
  }
  return cached?.html || '';
}

async function resolveDynamicSocialMeta(
  db: Firestore,
  path: string,
  siteOrigin: string,
): Promise<SeoMetaPayload> {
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

export function createSocialPreviewHandler(deps: {
  db: Firestore;
  resolveSiteOrigin: (req: { headers: Record<string, string | string[] | undefined> }) => string;
}) {
  const { db, resolveSiteOrigin } = deps;

  return async function handleSocialPreviewRequest(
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
      meta = await resolveDynamicSocialMeta(db, targetPath, siteOrigin);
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
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.status(200).send(renderedHtml);
  };
}
