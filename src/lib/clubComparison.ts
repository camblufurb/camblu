import { auth, isFirebaseConfigured } from './firebase';
import { getInheritedPerksForTier, PAID_MEMBERSHIP_TIERS } from './clubPricing';
import type {
  ClubComparisonRow,
  ClubPlanConfigEntry,
  PaidMembershipTier,
} from '../types/domain';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '');
const MAX_COMPARISON_ROWS = 30;

function formatDiscountCell(percent: number): string | boolean {
  const safe = Math.max(0, Math.min(100, Math.round(percent)));
  if (safe <= 0) return false;
  if (safe >= 100) return '100% Grátis';
  return `${safe}% off`;
}

/**
 * Gera de forma determinística as linhas da tabela comparativa a partir das regras
 * numéricas (`benefitsConfig`) e dos benefícios (`perks` + herança "Próximos") dos 4 planos.
 */
export function buildDeterministicComparisonRows(
  plans: Record<PaidMembershipTier, ClubPlanConfigEntry>,
): ClubComparisonRow[] {
  const rows: ClubComparisonRow[] = [];

  const discountDefs: ReadonlyArray<{
    feature: string;
    key: keyof ClubPlanConfigEntry['benefitsConfig'];
  }> = [
    { feature: 'Desconto automático na Lojinha Oficial', key: 'shopDiscountPercent' },
    { feature: 'Eventos CAMBLU (com ou sem Coffee)', key: 'regularEventDiscountPercent' },
    { feature: 'Inscrição na SECIMED', key: 'secimedDiscountPercent' },
  ];

  for (const def of discountDefs) {
    const hasAny = PAID_MEMBERSHIP_TIERS.some(
      (tier) => (plans[tier]?.benefitsConfig?.[def.key] ?? 0) > 0,
    );
    if (!hasAny) continue;
    rows.push({
      feature: def.feature,
      comum: formatDiscountCell(plans.comum?.benefitsConfig?.[def.key] ?? 0),
      raro: formatDiscountCell(plans.raro?.benefitsConfig?.[def.key] ?? 0),
      epico: formatDiscountCell(plans.epico?.benefitsConfig?.[def.key] ?? 0),
      lendario: formatDiscountCell(plans.lendario?.benefitsConfig?.[def.key] ?? 0),
    });
  }

  // Mapeia todos os benefícios efetivos (próprios + herdados via "Próximos") por texto normalizado
  const perkMap = new Map<
    string,
    {
      feature: string;
      tiers: Record<PaidMembershipTier, boolean>;
    }
  >();

  for (const tier of PAID_MEMBERSHIP_TIERS) {
    const ownPerks = plans[tier]?.perks ?? [];
    const inheritedPerks = getInheritedPerksForTier(plans, tier);
    const effectivePerks = [...ownPerks, ...inheritedPerks];

    for (const perk of effectivePerks) {
      const cleanText = perk.text.trim();
      if (!cleanText) continue;
      const key = cleanText.toLowerCase();
      let entry = perkMap.get(key);
      if (!entry) {
        entry = {
          feature: cleanText.slice(0, 180),
          tiers: { comum: false, raro: false, epico: false, lendario: false },
        };
        perkMap.set(key, entry);
      }
      entry.tiers[tier] = true;
    }
  }

  for (const entry of perkMap.values()) {
    if (rows.length >= MAX_COMPARISON_ROWS) break;
    rows.push({
      feature: entry.feature,
      comum: entry.tiers.comum,
      raro: entry.tiers.raro,
      epico: entry.tiers.epico,
      lendario: entry.tiers.lendario,
    });
  }

  return rows.slice(0, MAX_COMPARISON_ROWS);
}

/**
 * Solicita ao backend a verificação semântica com IA da tabela comparativa determinística,
 * mesclando benefícios equivalentes entre planos e removendo duplicidades com fallback seguro.
 */
export async function requestClubComparisonVerification(params: {
  plans: Record<PaidMembershipTier, ClubPlanConfigEntry>;
  deterministicRows: ClubComparisonRow[];
}): Promise<{ rows: ClubComparisonRow[]; verifiedByAi: boolean; summary?: string }> {
  if (!isFirebaseConfigured || !auth?.currentUser) {
    return { rows: params.deterministicRows, verifiedByAi: false };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);

  try {
    const token = await auth.currentUser.getIdToken();
    const res = await fetch(`${API_BASE_URL}/club/verify-comparison`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(params),
      signal: controller.signal,
    });

    if (!res.ok) {
      return { rows: params.deterministicRows, verifiedByAi: false };
    }

    const data = (await res.json()) as {
      rows?: ClubComparisonRow[];
      verifiedByAi?: boolean;
      summary?: string;
    };

    if (!Array.isArray(data.rows) || data.rows.length === 0) {
      return { rows: params.deterministicRows, verifiedByAi: false };
    }

    return {
      rows: data.rows.slice(0, MAX_COMPARISON_ROWS),
      verifiedByAi: Boolean(data.verifiedByAi),
      summary: typeof data.summary === 'string' ? data.summary : undefined,
    };
  } catch {
    return { rows: params.deterministicRows, verifiedByAi: false };
  } finally {
    clearTimeout(timeoutId);
  }
}
