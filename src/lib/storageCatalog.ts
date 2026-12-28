import { getDownloadURL, ref as storageRef } from 'firebase/storage';
import { API_BASE_URL, getAuthHeaders, isFirebaseConfigured, storage } from './firebase';
import { logWarn } from './logger';
import { LIGAS_SEED } from '../data/ligas';
import { GESTOES_SEED } from '../data/gestoes';
import { M3_SHAPE_ROTATION } from '../components/ExpressiveShapeFrame';
import { sortGestaoTermsDesc } from './gestoes';
import type { GestaoTerm, LigaAcademica } from '../types/domain';

export const LIGAS_CATALOG_STORAGE_PATH = 'catalog/ligas.json';
export const GESTOES_ARCHIVE_STORAGE_PATH = 'catalog/gestoes-archive.json';

interface CatalogEnvelope<T> {
  schemaVersion?: number;
  version?: number;
  updatedAt?: string;
  updatedBy?: string;
  count?: number;
  items?: T[];
}

const SEED_LOGO_BY_ID = new Map(LIGAS_SEED.map((l) => [l.id, l.logoUrl]));
const SEED_SHAPE_BY_ID = new Map(LIGAS_SEED.map((l) => [l.id, l.shape]));

/**
 * Garante que todas as ligas possuam fallback de logo local e moldura M3 Expressive variada
 * caso registros legados do Firestore/Storage venham sem `logoUrl`, sem `shape` ou todos colapsados em `squircle`.
 */
export function hydrateLigasWithFallbackLogos(items: LigaAcademica[]): LigaAcademica[] {
  const uniqueShapes = new Set(items.map((l) => (l.shape || '').trim()).filter(Boolean));
  const collapsedToDefaultShape =
    items.length > 1 && (uniqueShapes.size === 0 || (uniqueShapes.size === 1 && uniqueShapes.has('squircle')));

  return [...items]
    .sort((a, b) => a.acronym.localeCompare(b.acronym, 'pt-BR'))
    .map((liga, idx) => {
      const logo = (liga.logoUrl || '').trim() || SEED_LOGO_BY_ID.get(liga.id);
      const rawShape = (liga.shape || '').trim();
      const resolvedShape =
        !rawShape || collapsedToDefaultShape
          ? SEED_SHAPE_BY_ID.get(liga.id) || M3_SHAPE_ROTATION[idx % M3_SHAPE_ROTATION.length]
          : liga.shape;
      return {
        ...liga,
        ...(logo ? { logoUrl: logo } : {}),
        shape: resolvedShape,
      };
    });
}

async function fetchStorageCatalogJson<T>(storagePath: string): Promise<T[] | null> {
  if (!isFirebaseConfigured || !storage) return null;
  try {
    const url = await getDownloadURL(storageRef(storage, storagePath));
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    const payload = (await res.json()) as CatalogEnvelope<T> | T[];
    if (Array.isArray(payload)) return payload;
    if (payload && Array.isArray(payload.items)) return payload.items;
    return null;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== 'storage/object-not-found') {
      logWarn('StorageCatalog', `Não foi possível ler ${storagePath} direto do Storage`, err);
    }
    return null;
  }
}

/**
 * Carrega o catálogo oficial de Ligas Acadêmicas a partir do Firebase Storage (`catalog/ligas.json`),
 * com fallback automático para a API pública e para o seed oficial com brasões locais.
 */
export async function loadLigasFromStorageCatalog(): Promise<LigaAcademica[]> {
  const fromStorage = await fetchStorageCatalogJson<LigaAcademica>(LIGAS_CATALOG_STORAGE_PATH);
  if (fromStorage && fromStorage.length > 0) {
    return hydrateLigasWithFallbackLogos(fromStorage);
  }

  if (isFirebaseConfigured) {
    try {
      const res = await fetch(`${API_BASE_URL}/catalog/ligas`, { cache: 'no-cache' });
      if (res.ok) {
        const payload = (await res.json()) as { items?: LigaAcademica[] };
        if (Array.isArray(payload.items) && payload.items.length > 0) {
          return hydrateLigasWithFallbackLogos(payload.items);
        }
      }
    } catch (err) {
      logWarn('StorageCatalog', 'Fallback /api/catalog/ligas indisponível; usando seed oficial', err);
    }
  }

  return hydrateLigasWithFallbackLogos(LIGAS_SEED);
}

/**
 * Carrega o acervo histórico de gestões passadas do Firebase Storage (`catalog/gestoes-archive.json`),
 * com fallback para a API pública e para o seed oficial.
 */
export async function loadArchivedGestoesFromStorageCatalog(): Promise<GestaoTerm[]> {
  const fromStorage = await fetchStorageCatalogJson<GestaoTerm>(GESTOES_ARCHIVE_STORAGE_PATH);
  if (fromStorage && fromStorage.length > 0) {
    return sortGestaoTermsDesc(fromStorage);
  }

  if (isFirebaseConfigured) {
    try {
      const res = await fetch(`${API_BASE_URL}/catalog/gestoes-archive`, { cache: 'no-cache' });
      if (res.ok) {
        const payload = (await res.json()) as { items?: GestaoTerm[] };
        if (Array.isArray(payload.items) && payload.items.length > 0) {
          return sortGestaoTermsDesc(payload.items);
        }
      }
    } catch (err) {
      logWarn('StorageCatalog', 'Fallback /api/catalog/gestoes-archive indisponível; usando seed oficial', err);
    }
  }

  return sortGestaoTermsDesc(GESTOES_SEED);
}

/**
 * Salva/atualiza uma Liga Acadêmica no Storage via Cloud Function (com backup automático e proteção anti-wipe).
 */
export async function saveLigaToStorageCatalog(liga: LigaAcademica): Promise<LigaAcademica[]> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/catalog/ligas`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ liga }),
  });
  const payload = (await res.json().catch(() => null)) as { items?: LigaAcademica[]; error?: string } | null;
  if (!res.ok || !payload?.items) {
    throw new Error(payload?.error || 'Não foi possível salvar a liga no Storage.');
  }
  return hydrateLigasWithFallbackLogos(payload.items);
}

/**
 * Atualiza uma gestão já arquivada no Storage via Cloud Function (com backup automático).
 */
export async function saveArchivedGestaoToStorageCatalog(gestao: GestaoTerm): Promise<GestaoTerm[]> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/catalog/gestoes-archive/${encodeURIComponent(gestao.id)}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ gestao }),
  });
  const payload = (await res.json().catch(() => null)) as { items?: GestaoTerm[]; error?: string } | null;
  if (!res.ok || !payload?.items) {
    throw new Error(payload?.error || 'Não foi possível atualizar a gestão arquivada no Storage.');
  }
  return sortGestaoTermsDesc(payload.items);
}

/**
 * Arquiva automaticamente no Storage todas as gestões passadas presentes no Firestore,
 * mantendo apenas a gestão mais recente no Firestore.
 */
export async function archivePastGestoesToStorageCatalog(): Promise<{
  keptInFirestoreId: string | null;
  archivedIds: string[];
  items: GestaoTerm[];
}> {
  const headers = await getAuthHeaders();
  const res = await fetch(`${API_BASE_URL}/catalog/gestoes/archive`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const payload = (await res.json().catch(() => null)) as {
    keptInFirestoreId?: string | null;
    archivedIds?: string[];
    items?: GestaoTerm[];
    error?: string;
  } | null;
  if (!res.ok || !payload) {
    throw new Error(payload?.error || 'Não foi possível arquivar gestões passadas no Storage.');
  }
  return {
    keptInFirestoreId: payload.keptInFirestoreId ?? null,
    archivedIds: Array.isArray(payload.archivedIds) ? payload.archivedIds : [],
    items: sortGestaoTermsDesc(Array.isArray(payload.items) ? payload.items : []),
  };
}

/**
 * Consulta o saldo atual público da Transparência via endpoint de auto-cura caso `transparencyMeta/public`
 * ainda não tenha o campo `currentBalanceCents` sincronizado.
 */
export async function fetchPublicTransparencyBalance(): Promise<number | null> {
  if (!isFirebaseConfigured) return null;
  try {
    const res = await fetch(`${API_BASE_URL}/transparency/public-balance`, { cache: 'no-cache' });
    if (!res.ok) return null;
    const payload = (await res.json().catch(() => null)) as { currentBalanceCents?: number } | null;
    return typeof payload?.currentBalanceCents === 'number' && Number.isFinite(payload.currentBalanceCents)
      ? Math.round(payload.currentBalanceCents)
      : null;
  } catch {
    return null;
  }
}
