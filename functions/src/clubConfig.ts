import type { Firestore } from 'firebase-admin/firestore';
import {
  DEFAULT_SERVER_CLUB_CONFIG,
  normalizeServerClubConfig,
  type ServerClubConfig,
} from './pricing.js';

/**
 * Carrega a configuração vigente dos planos e benefícios do Clube CAMBLU (`clubConfig/plans`).
 * Caso o documento ainda não exista ou falhe a leitura, aplica o fallback padrão seguro.
 */
export async function loadServerClubConfig(db: Firestore): Promise<ServerClubConfig> {
  try {
    const snap = await db.collection('clubConfig').doc('plans').get();
    if (!snap.exists) {
      return DEFAULT_SERVER_CLUB_CONFIG;
    }
    return normalizeServerClubConfig((snap.data() || null) as Record<string, unknown> | null);
  } catch (err) {
    console.warn('[CAMBLU-API] Falha ao ler clubConfig/plans; usando fallback padrão', {
      message: (err as Error)?.message,
    });
    return DEFAULT_SERVER_CLUB_CONFIG;
  }
}
