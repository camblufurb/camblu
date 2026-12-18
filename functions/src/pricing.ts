export type MembershipTier = 'none' | 'comum' | 'raro' | 'epico' | 'lendario';
export type PaidMembershipTier = Exclude<MembershipTier, 'none'>;
export type MembershipCycle = 'mensal' | 'semestral';
export type MembershipTierCode = 0 | 1 | 2 | 3 | 4;

export const PAID_MEMBERSHIP_TIERS: readonly PaidMembershipTier[] = [
  'comum',
  'raro',
  'epico',
  'lendario',
] as const;

export const CLUB_MIN_PRICE_CENTS = 50; // Mínimo Stripe BRL (R$ 0,50)
export const CLUB_MAX_PRICE_CENTS = 1_000_000; // R$ 10.000,00

export const MEMBERSHIP_TIER_CODE_MAP: Record<MembershipTier, MembershipTierCode> = {
  none: 0,
  comum: 1,
  raro: 2,
  epico: 3,
  lendario: 4,
};

export const MEMBERSHIP_TIER_NAME_MAP: Record<MembershipTier, string> = {
  none: 'Sem plano ativo',
  comum: 'Comum',
  raro: 'Raro',
  epico: 'Épico',
  lendario: 'Lendário',
};

export interface ServerClubTierBenefitsConfig {
  shopDiscountPercent: number;
  regularEventDiscountPercent: number;
  secimedDiscountPercent: number;
}

export interface ServerClubPlanEntry {
  tier: PaidMembershipTier;
  name: string;
  monthlyCents: number;
  semesterCents: number;
  benefitsConfig: ServerClubTierBenefitsConfig;
}

export interface ServerClubConfig {
  plans: Record<PaidMembershipTier, ServerClubPlanEntry>;
}

export function getMembershipTierCode(
  tier: MembershipTier | string | undefined | null,
  active: boolean,
): MembershipTierCode {
  if (!active || !tier || tier === 'none') return 0;
  if (tier in MEMBERSHIP_TIER_CODE_MAP) {
    return MEMBERSHIP_TIER_CODE_MAP[tier as MembershipTier];
  }
  return 0;
}

export const CLUB_PRICE_MAP: Record<PaidMembershipTier, Record<MembershipCycle, number>> = {
  comum: { mensal: 350, semestral: 2000 },
  raro: { mensal: 700, semestral: 4000 },
  epico: { mensal: 1500, semestral: 8400 },
  lendario: { mensal: 5000, semestral: 30000 },
};

export const DEFAULT_SERVER_CLUB_CONFIG: ServerClubConfig = {
  plans: {
    comum: {
      tier: 'comum',
      name: 'Comum',
      monthlyCents: CLUB_PRICE_MAP.comum.mensal,
      semesterCents: CLUB_PRICE_MAP.comum.semestral,
      benefitsConfig: {
        shopDiscountPercent: 10,
        regularEventDiscountPercent: 10,
        secimedDiscountPercent: 10,
      },
    },
    raro: {
      tier: 'raro',
      name: 'Raro',
      monthlyCents: CLUB_PRICE_MAP.raro.mensal,
      semesterCents: CLUB_PRICE_MAP.raro.semestral,
      benefitsConfig: {
        shopDiscountPercent: 10,
        regularEventDiscountPercent: 100,
        secimedDiscountPercent: 10,
      },
    },
    epico: {
      tier: 'epico',
      name: 'Épico',
      monthlyCents: CLUB_PRICE_MAP.epico.mensal,
      semesterCents: CLUB_PRICE_MAP.epico.semestral,
      benefitsConfig: {
        shopDiscountPercent: 10,
        regularEventDiscountPercent: 100,
        secimedDiscountPercent: 100,
      },
    },
    lendario: {
      tier: 'lendario',
      name: 'Lendário',
      monthlyCents: CLUB_PRICE_MAP.lendario.mensal,
      semesterCents: CLUB_PRICE_MAP.lendario.semestral,
      benefitsConfig: {
        shopDiscountPercent: 10,
        regularEventDiscountPercent: 100,
        secimedDiscountPercent: 100,
      },
    },
  },
};

function clampPercent(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function clampPriceCents(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  const rounded = Math.round(val);
  if (rounded < CLUB_MIN_PRICE_CENTS || rounded > CLUB_MAX_PRICE_CENTS) return fallback;
  return rounded;
}

/** Normaliza o documento `clubConfig/plans` vindo do Firestore para uso seguro no checkout. */
export function normalizeServerClubConfig(raw?: Record<string, unknown> | null): ServerClubConfig {
  const rawPlans =
    raw && typeof raw === 'object' && raw.plans && typeof raw.plans === 'object'
      ? (raw.plans as Record<string, Record<string, unknown>>)
      : null;

  const plans = {} as Record<PaidMembershipTier, ServerClubPlanEntry>;
  for (const tier of PAID_MEMBERSHIP_TIERS) {
    const base = DEFAULT_SERVER_CLUB_CONFIG.plans[tier];
    const incoming = rawPlans?.[tier];
    if (!incoming || typeof incoming !== 'object') {
      plans[tier] = {
        ...base,
        benefitsConfig: { ...base.benefitsConfig },
      };
      continue;
    }

    const bc =
      incoming.benefitsConfig && typeof incoming.benefitsConfig === 'object'
        ? (incoming.benefitsConfig as Record<string, unknown>)
        : null;

    const name =
      typeof incoming.name === 'string' && incoming.name.trim()
        ? incoming.name.trim().slice(0, 60)
        : base.name;

    plans[tier] = {
      tier,
      name,
      monthlyCents: clampPriceCents(incoming.monthlyCents, base.monthlyCents),
      semesterCents: clampPriceCents(incoming.semesterCents, base.semesterCents),
      benefitsConfig: {
        shopDiscountPercent: clampPercent(bc?.shopDiscountPercent, base.benefitsConfig.shopDiscountPercent),
        regularEventDiscountPercent: clampPercent(
          bc?.regularEventDiscountPercent,
          base.benefitsConfig.regularEventDiscountPercent,
        ),
        secimedDiscountPercent: clampPercent(
          bc?.secimedDiscountPercent,
          base.benefitsConfig.secimedDiscountPercent,
        ),
      },
    };
  }

  return { plans };
}

export function getServerPlanPriceCents(
  tier: PaidMembershipTier,
  cycle: MembershipCycle,
  clubConfig?: ServerClubConfig | null,
): number {
  const plan = (clubConfig || DEFAULT_SERVER_CLUB_CONFIG).plans[tier];
  if (!plan) return 0;
  return cycle === 'mensal' ? plan.monthlyCents : plan.semesterCents;
}

/**
 * Resolve o preço cobrado no checkout Stripe para o Clube CAMBLU:
 * - Assinantes ativos vigentes renovando o mesmo plano e ciclo mantêm o valor antigo contratado (`membershipPriceCents` ou legado).
 * - Novas assinaturas, trocas de plano/ciclo, ou quem cancelou/expirou e voltou pagam o valor atual configurado no `/back`.
 */
export function resolveServerCheckoutMembershipPrice(
  tier: PaidMembershipTier,
  cycle: MembershipCycle,
  userData: {
    membershipTier?: string;
    membershipCycle?: string | null;
    membershipPriceCents?: number | null;
  } | null | undefined,
  isCurrentlyActive: boolean,
  clubConfig?: ServerClubConfig | null,
): { unitAmount: number; isGrandfathered: boolean } {
  const currentConfigPrice = getServerPlanPriceCents(tier, cycle, clubConfig);

  if (
    isCurrentlyActive &&
    userData &&
    userData.membershipTier === tier &&
    userData.membershipCycle === cycle
  ) {
    const lockedPrice =
      typeof userData.membershipPriceCents === 'number' &&
      Number.isFinite(userData.membershipPriceCents) &&
      userData.membershipPriceCents >= CLUB_MIN_PRICE_CENTS
        ? Math.round(userData.membershipPriceCents)
        : CLUB_PRICE_MAP[tier][cycle];

    return {
      unitAmount: lockedPrice,
      isGrandfathered: lockedPrice !== currentConfigPrice,
    };
  }

  return {
    unitAmount: currentConfigPrice,
    isGrandfathered: false,
  };
}

export interface ServerSubscriberBenefitsSubject {
  membershipTier?: string;
  membershipActive?: boolean;
  membershipBenefitsConfig?: Partial<ServerClubTierBenefitsConfig> | null;
}

/**
 * Garante que assinantes ativos no plano nunca percam benefícios legados/contratados
 * caso a gestão reduza os percentuais no `/back`.
 */
export function resolveServerSubscriberBenefitsConfig(
  tier: MembershipTier,
  active: boolean,
  clubConfig?: ServerClubConfig | null,
  userData?: ServerSubscriberBenefitsSubject | null,
): ServerClubTierBenefitsConfig {
  if (!active || tier === 'none') {
    return { shopDiscountPercent: 0, regularEventDiscountPercent: 0, secimedDiscountPercent: 0 };
  }
  const current = (clubConfig || DEFAULT_SERVER_CLUB_CONFIG).plans[tier]?.benefitsConfig ?? {
    shopDiscountPercent: 0,
    regularEventDiscountPercent: 0,
    secimedDiscountPercent: 0,
  };
  if (!userData || userData.membershipTier !== tier) {
    return current;
  }
  const legacyBase = DEFAULT_SERVER_CLUB_CONFIG.plans[tier].benefitsConfig;
  const locked = userData.membershipBenefitsConfig;
  return {
    shopDiscountPercent: Math.max(
      current.shopDiscountPercent,
      clampPercent(locked?.shopDiscountPercent, legacyBase.shopDiscountPercent),
    ),
    regularEventDiscountPercent: Math.max(
      current.regularEventDiscountPercent,
      clampPercent(locked?.regularEventDiscountPercent, legacyBase.regularEventDiscountPercent),
    ),
    secimedDiscountPercent: Math.max(
      current.secimedDiscountPercent,
      clampPercent(locked?.secimedDiscountPercent, legacyBase.secimedDiscountPercent),
    ),
  };
}

export function computeEventPricing(
  baseCents: number,
  event: { isSecimed?: boolean; hasCoffee?: boolean; category?: string },
  tier: MembershipTier,
  active: boolean,
  clubConfig?: ServerClubConfig | null,
  userData?: ServerSubscriberBenefitsSubject | null,
): { finalCents: number; discountCents: number; reason?: string } {
  if (!active || tier === 'none') {
    return { finalCents: baseCents, discountCents: 0 };
  }
  const plan = (clubConfig || DEFAULT_SERVER_CLUB_CONFIG).plans[tier];
  if (!plan) {
    return { finalCents: baseCents, discountCents: 0 };
  }

  const effectiveBenefits = userData
    ? resolveServerSubscriberBenefitsConfig(tier, active, clubConfig, userData)
    : plan.benefitsConfig;

  const discountPercent = event.isSecimed
    ? effectiveBenefits.secimedDiscountPercent
    : effectiveBenefits.regularEventDiscountPercent;

  if (discountPercent <= 0) {
    return { finalCents: baseCents, discountCents: 0 };
  }
  if (discountPercent >= 100) {
    return {
      finalCents: 0,
      discountCents: baseCents,
      reason: event.isSecimed
        ? `Gratuidade Clube ${plan.name} (100%)`
        : `Gratuidade Clube ${plan.name} (Evento CAMBLU)`,
    };
  }
  const discountCents = Math.round(baseCents * (discountPercent / 100));
  return {
    finalCents: Math.max(0, baseCents - discountCents),
    discountCents,
    reason: `Desconto Clube ${plan.name} (${discountPercent}%)`,
  };
}

export function computeShopPricing(
  subtotalCents: number,
  tier: MembershipTier,
  active: boolean,
  clubConfig?: ServerClubConfig | null,
  userData?: ServerSubscriberBenefitsSubject | null,
): { totalCents: number; discountCents: number } {
  if (!active || tier === 'none') {
    return { totalCents: subtotalCents, discountCents: 0 };
  }
  const plan = (clubConfig || DEFAULT_SERVER_CLUB_CONFIG).plans[tier];
  const discountPercent = userData
    ? resolveServerSubscriberBenefitsConfig(tier, active, clubConfig, userData).shopDiscountPercent
    : (plan?.benefitsConfig.shopDiscountPercent ?? 0);
  if (discountPercent <= 0) {
    return { totalCents: subtotalCents, discountCents: 0 };
  }
  if (discountPercent >= 100) {
    return { totalCents: 0, discountCents: subtotalCents };
  }
  const discountCents = Math.round(subtotalCents * (discountPercent / 100));
  return { totalCents: Math.max(0, subtotalCents - discountCents), discountCents };
}
