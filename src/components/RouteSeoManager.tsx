import { useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAppData } from '../context/AppDataContext';
import { PRODUCTS_SEED } from '../data/catalogSeeds';
import { isFirebaseConfigured } from '../lib/firebase';
import { applyDocumentSeo, resolveRouteSeo } from '../lib/seo';
import { getCanonicalSiteOrigin } from '../lib/validators';

/**
 * Sincroniza os metadados de `<head>` (título, descrição, canonical, OpenGraph, Twitter Cards,
 * robots e JSON-LD Schema.org) a cada navegação no cliente, centralizando o domínio oficial `camblu.org`,
 * e envia eventos de navegação SPA para o `dataLayer` do Google Tag Manager.
 */
export function RouteSeoManager() {
  const { pathname, search } = useLocation();
  const { events, products } = useAppData();
  const isInitialRouteRef = useRef(true);

  const mergedProducts = useMemo(() => {
    if (isFirebaseConfigured) {
      return products;
    }
    const byId = new Map(PRODUCTS_SEED.map((item) => [item.id, item]));
    for (const p of products) {
      byId.set(p.id, p);
    }
    return Array.from(byId.values());
  }, [products]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const seoMeta = resolveRouteSeo(pathname, getCanonicalSiteOrigin(), {
      events,
      products: mergedProducts,
    });
    applyDocumentSeo(seoMeta);
  }, [pathname, events, mergedProducts]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isInitialRouteRef.current) {
      isInitialRouteRef.current = false;
      return;
    }
    const dataLayer = (window as Window & { dataLayer?: Array<Record<string, unknown>> }).dataLayer;
    if (!Array.isArray(dataLayer)) return;
    dataLayer.push({
      event: 'page_view',
      page_path: `${pathname}${search}`,
      page_location: window.location.href,
      page_title: document.title,
    });
  }, [pathname, search]);

  return null;
}
