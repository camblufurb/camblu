import type {
  CambluEvent,
  ClubComparisonRow,
  ClubConfig,
  ClubPerkEntry,
  ClubPlanConfigEntry,
  ClubTierBenefitsConfig,
  MembershipCycle,
  MembershipTier,
  PaidMembershipTier,
} from '../types/domain';

export type { ClubComparisonRow, ClubPerkEntry };

export type MembershipTierCode = 0 | 1 | 2 | 3 | 4;

export const PAID_MEMBERSHIP_TIERS: readonly PaidMembershipTier[] = ['comum', 'raro', 'epico', 'lendario'] as const;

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

/**
 * Retorna o código numérico do plano de 0 (sem plano ativo) a 4 (Lendário).
 */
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

export interface ClubPlanInfo {
  tier: PaidMembershipTier;
  name: string;
  levelLabel: string;
  tagline: string;
  icon: string;
  themeColor: string;
  glowColor: string;
  accentColor: string;
  gradientCss: string;
  monthlyCents: number;
  semesterCents: number;
  shimmer: boolean;
  popular?: boolean;
  benefitsConfig: ClubTierBenefitsConfig;
  benefits: string[];
  perks: ClubPerkEntry[];
}

export const CLUB_PLANS: ClubPlanInfo[] = [
  {
    tier: 'comum',
    name: 'Comum',
    levelLabel: 'Nível 1 · Essencial',
    tagline: 'Entrada no Clube com Carteirinha de Estudante digital, descontos fixos na Lojinha, eventos e benefícios de calouro.',
    icon: 'verified',
    themeColor: '#22a06b',
    glowColor: 'rgb(34 160 107 / 0.24)',
    accentColor: '#c7ecd9',
    gradientCss: 'linear-gradient(145deg, #0c3b28 0%, #176645 60%, #22a06b 100%)',
    monthlyCents: 350,
    semesterCents: 2000,
    shimmer: false,
    benefitsConfig: {
      shopDiscountPercent: 10,
      regularEventDiscountPercent: 10,
      secimedDiscountPercent: 10,
    },
    benefits: [
      'Carteirinha de Estudante Digital com QR Code de autenticidade (FURB)',
      '10% de desconto automático na Lojinha Oficial CAMBLU',
      '10% de desconto em todos os eventos pagos e na SECIMED',
      'Camiseta oficial gratuita exclusiva para calouros',
    ],
    perks: [
      { text: 'Carteirinha de Estudante Digital com QR Code de validação (FURB)', icon: 'badge', isNewAtTier: true },
      { text: '10% de desconto automático na Lojinha Oficial CAMBLU', icon: 'shopping_bag', isNewAtTier: true },
      { text: '10% de desconto em todos os eventos pagos e na SECIMED', icon: 'confirmation_number', isNewAtTier: true },
      { text: 'Camiseta oficial gratuita exclusiva para calouros', icon: 'checkroom', isNewAtTier: true },
    ],
  },
  {
    tier: 'raro',
    name: 'Raro',
    levelLabel: 'Nível 2 · Mais Escolhido',
    tagline: 'Todo o pacote Comum somado à entrada gratuita nos eventos CAMBLU (com ou sem Coffee).',
    icon: 'bolt',
    themeColor: '#3b82f7',
    glowColor: 'rgb(59 130 247 / 0.28)',
    accentColor: '#dbe9ff',
    gradientCss: 'linear-gradient(145deg, #0b265a 0%, #1d55b8 55%, #3b82f7 100%)',
    monthlyCents: 700,
    semesterCents: 4000,
    shimmer: false,
    popular: true,
    benefitsConfig: {
      shopDiscountPercent: 10,
      regularEventDiscountPercent: 100,
      secimedDiscountPercent: 10,
    },
    benefits: [
      'Todos os benefícios do plano Comum',
      'Ingresso gratuito em todos os eventos do CAMBLU com ou sem Coffee (exceto SECIMED)',
      'Acesso às parcerias Spaiq e Gorit PRO',
    ],
    perks: [
      { text: 'Ingresso gratuito em todos os eventos do CAMBLU, com ou sem Coffee (exceto SECIMED)', icon: 'confirmation_number', isNewAtTier: true },
      { text: 'Acesso às parcerias acadêmicas Spaiq e Gorit PRO', icon: 'auto_stories', isNewAtTier: true },
      { text: 'Carteirinha de Estudante Digital com QR Code de validação (FURB)', icon: 'badge' },
      { text: '10% de desconto automático na Lojinha Oficial CAMBLU', icon: 'shopping_bag' },
      { text: '10% de desconto na inscrição da SECIMED', icon: 'science' },
      { text: 'Camiseta oficial gratuita exclusiva para calouros', icon: 'checkroom' },
    ],
  },
  {
    tier: 'epico',
    name: 'Épico',
    levelLabel: 'Nível 3 · Passe Total',
    tagline: 'Entrada livre em TODOS os eventos (incluindo SECIMED) + consumação gratuita.',
    icon: 'diamond',
    themeColor: '#7c3aed',
    glowColor: 'rgb(124 58 237 / 0.30)',
    accentColor: '#ede9fe',
    gradientCss: 'linear-gradient(145deg, #270e59 0%, #5523b5 58%, #7c3aed 100%)',
    monthlyCents: 1500,
    semesterCents: 8400,
    shimmer: false,
    benefitsConfig: {
      shopDiscountPercent: 10,
      regularEventDiscountPercent: 100,
      secimedDiscountPercent: 100,
    },
    benefits: [
      'Todos os benefícios do plano Raro',
      'Ingresso grátis em TODOS os eventos do CAMBLU (incluindo SECIMED)',
      '1 comida ou bebida grátis em qualquer evento do CAMBLU',
    ],
    perks: [
      { text: 'Ingresso gratuito na SECIMED — Semana Científica de Medicina FURB', icon: 'science', isNewAtTier: true },
      { text: '1 comida ou bebida grátis em qualquer evento do CAMBLU', icon: 'restaurant', isNewAtTier: true },
      { text: 'Ingresso gratuito em TODOS os demais eventos com ou sem Coffee', icon: 'celebration' },
      { text: 'Carteirinha de Estudante Digital com QR Code de validação (FURB)', icon: 'badge' },
      { text: '10% de desconto automático na Lojinha Oficial CAMBLU', icon: 'shopping_bag' },
      { text: 'Simpósios e eventos CAMBLU com Coffee 100% gratuitos', icon: 'local_cafe' },
      { text: 'Camiseta oficial gratuita exclusiva para calouros', icon: 'checkroom' },
      { text: 'Acesso às parcerias acadêmicas Spaiq e Gorit PRO', icon: 'auto_stories' },
    ],
  },
  {
    tier: 'lendario',
    name: 'Lendário',
    levelLabel: 'Nível 4 · Ultra Premium',
    tagline: 'O nível máximo do Clube com todos os eventos, consumação e prioridade total.',
    icon: 'workspace_premium',
    themeColor: '#d4a117',
    glowColor: 'rgb(212 161 23 / 0.38)',
    accentColor: '#fbf3d5',
    gradientCss: 'linear-gradient(145deg, #2a1d02 0%, #684b06 62%, #a67a0d 100%)',
    monthlyCents: 5000,
    semesterCents: 30000,
    shimmer: true,
    benefitsConfig: {
      shopDiscountPercent: 10,
      regularEventDiscountPercent: 100,
      secimedDiscountPercent: 100,
    },
    benefits: [
      'Todos os benefícios do plano Épico',
      'Acesso prioritário a benefícios exclusivos futuros',
    ],
    perks: [
      { text: '[COMING SOON]', icon: 'workspace_premium', isNewAtTier: true },
      { text: 'Ingresso gratuito na SECIMED — Semana Científica de Medicina FURB', icon: 'science' },
      { text: '1 comida ou bebida grátis em qualquer evento do CAMBLU', icon: 'restaurant' },
      { text: 'Ingresso gratuito em TODOS os demais eventos com ou sem Coffee', icon: 'celebration' },
      { text: 'Carteirinha de Estudante Digital com QR Code de validação (FURB)', icon: 'badge' },
      { text: '10% de desconto automático na Lojinha Oficial CAMBLU', icon: 'shopping_bag' },
      { text: 'Simpósios e eventos CAMBLU com Coffee 100% gratuitos', icon: 'local_cafe' },
      { text: 'Camiseta oficial gratuita exclusiva para calouros', icon: 'checkroom' },
      { text: 'Acesso às parcerias acadêmicas Spaiq e Gorit PRO', icon: 'auto_stories' },
    ],
  },
];

export const CLUB_COMPARISON_ROWS: ClubComparisonRow[] = [
  { feature: 'Carteirinha de Estudante Digital com QR Code (FURB)', comum: true, raro: true, epico: true, lendario: true },
  { feature: '10% de desconto automático na Lojinha', comum: true, raro: true, epico: true, lendario: true },
  { feature: 'Camiseta oficial grátis para calouros', comum: true, raro: true, epico: true, lendario: true },
  { feature: 'Parcerias acadêmicas Spaiq & Gorit PRO', comum: false, raro: true, epico: true, lendario: true },
  { feature: 'Desconto nos eventos pagos e SECIMED', comum: '10% off', raro: '10% SECIMED', epico: '100% Grátis', lendario: '100% Grátis' },
  { feature: 'Entrada gratuita em todos os eventos do CAMBLU (com ou sem Coffee)', comum: false, raro: true, epico: true, lendario: true },
  { feature: 'Ingresso gratuito na SECIMED', comum: false, raro: false, epico: true, lendario: true },
  { feature: '1 comida ou bebida grátis por evento CAMBLU', comum: false, raro: false, epico: true, lendario: true },
  { feature: 'Prioridade em novos benefícios exclusivos', comum: false, raro: false, epico: false, lendario: true },
];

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

function sanitizePerk(raw: unknown): ClubPerkEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ClubPerkEntry>;
  const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 220) : '';
  if (!text) return null;
  const icon =
    typeof obj.icon === 'string' && /^[a-z0-9_]{1,50}$/.test(obj.icon.trim())
      ? obj.icon.trim()
      : 'check_circle';
  return {
    text,
    icon,
    ...(obj.isNewAtTier ? { isNewAtTier: true } : {}),
    ...(obj.cascadeToHigherTiers ? { cascadeToHigherTiers: true } : {}),
  };
}

function sanitizeComparisonCell(val: unknown): string | boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const clean = val.trim().slice(0, 60);
    return clean || false;
  }
  return false;
}

function sanitizeComparisonRow(raw: unknown): ClubComparisonRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ClubComparisonRow>;
  const feature = typeof obj.feature === 'string' ? obj.feature.trim().slice(0, 180) : '';
  if (!feature) return null;
  return {
    feature,
    comum: sanitizeComparisonCell(obj.comum),
    raro: sanitizeComparisonCell(obj.raro),
    epico: sanitizeComparisonCell(obj.epico),
    lendario: sanitizeComparisonCell(obj.lendario),
  };
}

/** Constrói uma cópia limpa da configuração padrão do Clube CAMBLU. */
export function buildDefaultClubConfig(): ClubConfig {
  const plans = {} as Record<PaidMembershipTier, ClubPlanConfigEntry>;
  for (const plan of CLUB_PLANS) {
    plans[plan.tier] = {
      tier: plan.tier,
      name: plan.name,
      levelLabel: plan.levelLabel,
      tagline: plan.tagline,
      monthlyCents: plan.monthlyCents,
      semesterCents: plan.semesterCents,
      ...(plan.popular ? { popular: true } : {}),
      benefitsConfig: { ...plan.benefitsConfig },
      perks: plan.perks.map((p) => ({ ...p })),
    };
  }
  return {
    plans,
    comparisonRows: CLUB_COMPARISON_ROWS.map((row) => ({ ...row })),
    updatedAt: '',
  };
}

export const DEFAULT_CLUB_CONFIG: ClubConfig = buildDefaultClubConfig();

/**
 * Normaliza e mescla um documento `clubConfig/plans` vindo do Firestore ou localStorage
 * com os padrões seguros de cada plano, evitando valores inválidos.
 */
export function normalizeClubConfig(raw?: Partial<ClubConfig> | null): ClubConfig {
  const defaults = buildDefaultClubConfig();
  if (!raw || typeof raw !== 'object') return defaults;

  const plans = {} as Record<PaidMembershipTier, ClubPlanConfigEntry>;
  for (const tier of PAID_MEMBERSHIP_TIERS) {
    const base = defaults.plans[tier];
    const incoming = raw.plans?.[tier];
    if (!incoming || typeof incoming !== 'object') {
      plans[tier] = base;
      continue;
    }

    const name = typeof incoming.name === 'string' && incoming.name.trim()
      ? incoming.name.trim().slice(0, 60)
      : base.name;
    const levelLabel = typeof incoming.levelLabel === 'string' && incoming.levelLabel.trim()
      ? incoming.levelLabel.trim().slice(0, 80)
      : base.levelLabel;
    const tagline = typeof incoming.tagline === 'string'
      ? incoming.tagline.trim().slice(0, 260)
      : base.tagline;

    const rawPerks = Array.isArray(incoming.perks)
      ? incoming.perks.map(sanitizePerk).filter((p): p is ClubPerkEntry => Boolean(p)).slice(0, 20)
      : null;

    const bc = incoming.benefitsConfig;
    plans[tier] = {
      tier,
      name,
      levelLabel,
      tagline,
      monthlyCents: clampPriceCents(incoming.monthlyCents, base.monthlyCents),
      semesterCents: clampPriceCents(incoming.semesterCents, base.semesterCents),
      ...(typeof incoming.popular === 'boolean' ? (incoming.popular ? { popular: true } : {}) : (base.popular ? { popular: true } : {})),
      benefitsConfig: {
        shopDiscountPercent: clampPercent(bc?.shopDiscountPercent, base.benefitsConfig.shopDiscountPercent),
        regularEventDiscountPercent: clampPercent(bc?.regularEventDiscountPercent, base.benefitsConfig.regularEventDiscountPercent),
        secimedDiscountPercent: clampPercent(bc?.secimedDiscountPercent, base.benefitsConfig.secimedDiscountPercent),
      },
      perks: rawPerks && rawPerks.length > 0 ? rawPerks : base.perks,
    };
  }

  const rawRows = Array.isArray(raw.comparisonRows)
    ? raw.comparisonRows.map(sanitizeComparisonRow).filter((r): r is ClubComparisonRow => Boolean(r)).slice(0, 30)
    : null;

  return {
    plans,
    comparisonRows: rawRows !== null ? rawRows : defaults.comparisonRows,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt.slice(0, 50) : '',
  };
}

/**
 * Retorna os benefícios herdados de planos inferiores que possuem `cascadeToHigherTiers: true`,
 * sempre sem destaque (`isNewAtTier: false`) e deduplicados pelo texto normalizado.
 */
export function getInheritedPerksForTier(
  plansByTier: Record<PaidMembershipTier, ClubPlanConfigEntry>,
  targetTier: PaidMembershipTier,
): ClubPerkEntry[] {
  const targetIdx = PAID_MEMBERSHIP_TIERS.indexOf(targetTier);
  if (targetIdx <= 0) return [];

  const seenTexts = new Set(
    (plansByTier[targetTier]?.perks ?? [])
      .map((p) => p.text.trim().toLowerCase())
      .filter(Boolean),
  );
  const inherited: ClubPerkEntry[] = [];

  for (let i = targetIdx - 1; i >= 0; i -= 1) {
    const sourceTier = PAID_MEMBERSHIP_TIERS[i];
    const sourcePerks = plansByTier[sourceTier]?.perks ?? [];
    for (const perk of sourcePerks) {
      if (!perk.cascadeToHigherTiers) continue;
      const cleanText = perk.text.trim();
      if (!cleanText) continue;
      const key = cleanText.toLowerCase();
      if (seenTexts.has(key)) continue;
      seenTexts.add(key);
      inherited.push({
        text: cleanText,
        icon: perk.icon || 'check_circle',
        isNewAtTier: false,
      });
    }
  }

  return inherited;
}

/** Resolve a lista completa de planos mesclando visual fixo + valores/benefícios configurados. */
export function resolveClubPlans(clubConfig?: ClubConfig | null): ClubPlanInfo[] {
  const normalized = clubConfig ? normalizeClubConfig(clubConfig) : DEFAULT_CLUB_CONFIG;
  return CLUB_PLANS.map((base) => {
    const override = normalized.plans[base.tier];
    const inheritedPerks = getInheritedPerksForTier(normalized.plans, base.tier);
    const resolvedPerks = [...override.perks, ...inheritedPerks];
    return {
      ...base,
      name: override.name,
      levelLabel: override.levelLabel,
      tagline: override.tagline,
      monthlyCents: override.monthlyCents,
      semesterCents: override.semesterCents,
      popular: override.popular,
      benefitsConfig: override.benefitsConfig,
      perks: resolvedPerks,
      benefits: resolvedPerks.map((p) => p.text),
    };
  });
}

/** Resolve as linhas da tabela comparativa usando a configuração atual ou padrão. */
export function resolveClubComparisonRows(clubConfig?: ClubConfig | null): ClubComparisonRow[] {
  if (!clubConfig) return CLUB_COMPARISON_ROWS;
  return normalizeClubConfig(clubConfig).comparisonRows;
}

/** Retorna as regras numéricas de desconto configuradas para um nível do Clube. */
export function getTierBenefitsConfig(
  tier: MembershipTier,
  clubConfig?: ClubConfig | null,
): ClubTierBenefitsConfig {
  if (tier === 'none') {
    return {
      shopDiscountPercent: 0,
      regularEventDiscountPercent: 0,
      secimedDiscountPercent: 0,
    };
  }
  const plans = resolveClubPlans(clubConfig);
  const found = plans.find((p) => p.tier === tier);
  return (
    found?.benefitsConfig ?? {
      shopDiscountPercent: 0,
      regularEventDiscountPercent: 0,
      secimedDiscountPercent: 0,
    }
  );
}

/** Retorna os benefícios percentuais padrão originais (legado) de um nível antes de customizações no `/back`. */
export function getLegacyTierBenefitsConfig(tier: MembershipTier): ClubTierBenefitsConfig {
  if (tier === 'none') {
    return {
      shopDiscountPercent: 0,
      regularEventDiscountPercent: 0,
      secimedDiscountPercent: 0,
    };
  }
  const base = CLUB_PLANS.find((p) => p.tier === tier);
  return (
    base?.benefitsConfig ?? {
      shopDiscountPercent: 0,
      regularEventDiscountPercent: 0,
      secimedDiscountPercent: 0,
    }
  );
}

export interface SubscriberBenefitSubject {
  membershipActive?: boolean;
  membershipTier?: MembershipTier | string | null;
  membershipValidUntil?: string | null;
  membershipBenefitsConfig?: Partial<ClubTierBenefitsConfig> | null;
}

/**
 * Resolve os benefícios efetivos para um usuário no seu plano:
 * - Assinantes ativos e vigentes no plano nunca perdem benefícios garantidos no plano legado
 *   (ou no snapshot contratado) caso a gestão reduza descontos no `/back`.
 * - Se a gestão aumentar o benefício no `/back`, o assinante também aproveita o maior percentual.
 */
export function resolveSubscriberBenefitsConfig(
  tier: MembershipTier,
  subscriber?: SubscriberBenefitSubject | null,
  clubConfig?: ClubConfig | null,
  referenceTimeMs = Date.now(),
): ClubTierBenefitsConfig {
  const currentConfig = getTierBenefitsConfig(tier, clubConfig);
  if (tier === 'none' || !subscriber || !subscriber.membershipActive) {
    return currentConfig;
  }

  const normalizedSubscriberTier = String(subscriber.membershipTier ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (normalizedSubscriberTier !== tier) {
    return currentConfig;
  }

  if (subscriber.membershipValidUntil) {
    const validMs = new Date(subscriber.membershipValidUntil).getTime();
    if (!Number.isNaN(validMs) && validMs <= referenceTimeMs) {
      return currentConfig;
    }
  }

  const legacyBase = getLegacyTierBenefitsConfig(tier);
  const locked = subscriber.membershipBenefitsConfig;
  return {
    shopDiscountPercent: Math.max(
      currentConfig.shopDiscountPercent,
      clampPercent(locked?.shopDiscountPercent, legacyBase.shopDiscountPercent),
    ),
    regularEventDiscountPercent: Math.max(
      currentConfig.regularEventDiscountPercent,
      clampPercent(locked?.regularEventDiscountPercent, legacyBase.regularEventDiscountPercent),
    ),
    secimedDiscountPercent: Math.max(
      currentConfig.secimedDiscountPercent,
      clampPercent(locked?.secimedDiscountPercent, legacyBase.secimedDiscountPercent),
    ),
  };
}

export function getPlanPriceCents(
  tier: PaidMembershipTier,
  cycle: MembershipCycle,
  clubConfig?: ClubConfig | null,
): number {
  const plans = resolveClubPlans(clubConfig);
  const plan = plans.find((p) => p.tier === tier);
  if (!plan) return 0;
  return cycle === 'mensal' ? plan.monthlyCents : plan.semesterCents;
}

/** Retorna o preço padrão original (legado) de um plano/ciclo antes de customizações no `/back`. */
export function getLegacyPlanPriceCents(tier: PaidMembershipTier, cycle: MembershipCycle): number {
  const base = CLUB_PLANS.find((p) => p.tier === tier);
  if (!base) return 0;
  return cycle === 'mensal' ? base.monthlyCents : base.semesterCents;
}

/**
 * Resolve o preço efetivo exibido/cobrado para um usuário em um plano e ciclo:
 * - Quem já possui assinatura ativa e vigente no mesmo plano e ciclo mantém o preço antigo contratado.
 * - Novas assinaturas, trocas de plano/ciclo ou quem cancelou/expirou e voltou paga o novo preço configurado.
 */
export function resolveSubscriberPlanPrice(
  tier: PaidMembershipTier,
  cycle: MembershipCycle,
  subscriber: {
    membershipActive?: boolean;
    membershipTier?: MembershipTier;
    membershipCycle?: MembershipCycle | null;
    membershipValidUntil?: string | null;
    membershipPriceCents?: number | null;
  } | null | undefined,
  clubConfig?: ClubConfig | null,
  referenceTimeMs = Date.now(),
): { priceCents: number; isGrandfathered: boolean; currentConfigPriceCents: number } {
  const currentConfigPriceCents = getPlanPriceCents(tier, cycle, clubConfig);
  if (!subscriber || !subscriber.membershipActive || subscriber.membershipTier !== tier) {
    return { priceCents: currentConfigPriceCents, isGrandfathered: false, currentConfigPriceCents };
  }

  if (subscriber.membershipValidUntil) {
    const validMs = new Date(subscriber.membershipValidUntil).getTime();
    if (!Number.isNaN(validMs) && validMs <= referenceTimeMs) {
      return { priceCents: currentConfigPriceCents, isGrandfathered: false, currentConfigPriceCents };
    }
  }

  if (subscriber.membershipCycle !== cycle) {
    return { priceCents: currentConfigPriceCents, isGrandfathered: false, currentConfigPriceCents };
  }

  const lockedPriceCents =
    typeof subscriber.membershipPriceCents === 'number' &&
    Number.isFinite(subscriber.membershipPriceCents) &&
    subscriber.membershipPriceCents >= CLUB_MIN_PRICE_CENTS
      ? Math.round(subscriber.membershipPriceCents)
      : getLegacyPlanPriceCents(tier, cycle);

  return {
    priceCents: lockedPriceCents,
    isGrandfathered: lockedPriceCents !== currentConfigPriceCents,
    currentConfigPriceCents,
  };
}

export function calculateEventTicketPrice(
  basePriceCents: number,
  event: Pick<CambluEvent, 'isSecimed' | 'hasCoffee' | 'category'>,
  tier: MembershipTier,
  membershipActive: boolean,
  clubConfig?: ClubConfig | null,
  subscriber?: SubscriberBenefitSubject | null,
): { finalCents: number; discountCents: number; discountPercent?: number; reason?: string } {
  if (!membershipActive || tier === 'none') {
    return { finalCents: basePriceCents, discountCents: 0, discountPercent: 0 };
  }

  const plans = resolveClubPlans(clubConfig);
  const plan = plans.find((p) => p.tier === tier);
  if (!plan) {
    return { finalCents: basePriceCents, discountCents: 0, discountPercent: 0 };
  }

  const effectiveBenefits = subscriber
    ? resolveSubscriberBenefitsConfig(tier, subscriber, clubConfig)
    : plan.benefitsConfig;

  const discountPercent = event.isSecimed
    ? effectiveBenefits.secimedDiscountPercent
    : effectiveBenefits.regularEventDiscountPercent;

  if (discountPercent <= 0) {
    return { finalCents: basePriceCents, discountCents: 0, discountPercent: 0 };
  }

  if (discountPercent >= 100) {
    return {
      finalCents: 0,
      discountCents: basePriceCents,
      discountPercent: 100,
      reason: event.isSecimed
        ? `Gratuidade Clube ${plan.name} (100%)`
        : `Gratuidade Clube ${plan.name} (Evento CAMBLU)`,
    };
  }

  const discountCents = Math.round(basePriceCents * (discountPercent / 100));
  return {
    finalCents: Math.max(0, basePriceCents - discountCents),
    discountCents,
    discountPercent,
    reason: `Desconto Clube ${plan.name} (${discountPercent}%)`,
  };
}

export function calculateShopPrice(
  subtotalCents: number,
  tier: MembershipTier,
  membershipActive: boolean,
  clubConfig?: ClubConfig | null,
  subscriber?: SubscriberBenefitSubject | null,
): { totalCents: number; discountCents: number } {
  if (!membershipActive || tier === 'none') {
    return { totalCents: subtotalCents, discountCents: 0 };
  }
  const { shopDiscountPercent } = subscriber
    ? resolveSubscriberBenefitsConfig(tier, subscriber, clubConfig)
    : getTierBenefitsConfig(tier, clubConfig);
  if (shopDiscountPercent <= 0) {
    return { totalCents: subtotalCents, discountCents: 0 };
  }
  if (shopDiscountPercent >= 100) {
    return { totalCents: 0, discountCents: subtotalCents };
  }
  const discountCents = Math.round(subtotalCents * (shopDiscountPercent / 100));
  return {
    totalCents: Math.max(0, subtotalCents - discountCents),
    discountCents,
  };
}
