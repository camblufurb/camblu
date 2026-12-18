import { describe, expect, it } from 'vitest';
import {
  buildDefaultClubConfig,
  CLUB_COMPARISON_ROWS,
  CLUB_PLANS,
  calculateEventTicketPrice,
  calculateShopPrice,
  getMembershipTierCode,
  getPlanPriceCents,
  normalizeClubConfig,
  resolveClubComparisonRows,
  resolveClubPlans,
  resolveSubscriberBenefitsConfig,
  resolveSubscriberPlanPrice,
} from '../clubPricing';
import {
  computeEventPricing,
  computeShopPricing,
  normalizeServerClubConfig,
  resolveServerCheckoutMembershipPrice,
  resolveServerSubscriberBenefitsConfig,
} from '../../../functions/src/pricing';

describe('clubPricing', () => {
  const secimedEvent = { isSecimed: true, hasCoffee: true, category: 'secimed' as const };
  const coffeeEvent = { isSecimed: false, hasCoffee: true, category: 'camblu_coffee' as const };
  const noCoffeeEvent = { isSecimed: false, hasCoffee: false, category: 'academico' as const };

  it('gives 10% off on shop for any active club tier', () => {
    expect(calculateShopPrice(10000, 'comum', true)).toEqual({ totalCents: 9000, discountCents: 1000 });
    expect(calculateShopPrice(10000, 'lendario', true)).toEqual({ totalCents: 9000, discountCents: 1000 });
    expect(calculateShopPrice(10000, 'raro', false)).toEqual({ totalCents: 10000, discountCents: 0 });
  });

  it('applies exact tier rules to regular events (with or without coffee) and SECIMED', () => {
    // Comum gets 10% on regular events and SECIMED
    expect(calculateEventTicketPrice(5000, coffeeEvent, 'comum', true).finalCents).toBe(4500);
    expect(calculateEventTicketPrice(4000, noCoffeeEvent, 'comum', true).finalCents).toBe(3600);
    expect(calculateEventTicketPrice(6500, secimedEvent, 'comum', true).finalCents).toBe(5850);

    // Raro gets ALL regular events free (even without coffee), and 10% on SECIMED
    expect(calculateEventTicketPrice(5000, coffeeEvent, 'raro', true).finalCents).toBe(0);
    expect(calculateEventTicketPrice(4000, noCoffeeEvent, 'raro', true).finalCents).toBe(0);
    expect(calculateEventTicketPrice(6500, secimedEvent, 'raro', true).finalCents).toBe(5850);

    // Épico & Lendário get all events free including SECIMED
    expect(calculateEventTicketPrice(4000, noCoffeeEvent, 'epico', true).finalCents).toBe(0);
    expect(calculateEventTicketPrice(6500, secimedEvent, 'epico', true).finalCents).toBe(0);
    expect(calculateEventTicketPrice(6500, secimedEvent, 'lendario', true).finalCents).toBe(0);
  });

  it('grants Spaiq and Gorit PRO access starting at Raro tier', () => {
    const comumPlan = CLUB_PLANS.find((plan) => plan.tier === 'comum');
    const raroPlan = CLUB_PLANS.find((plan) => plan.tier === 'raro');
    const epicoPlan = CLUB_PLANS.find((plan) => plan.tier === 'epico');
    const lendarioPlan = CLUB_PLANS.find((plan) => plan.tier === 'lendario');

    expect(comumPlan?.benefits.join(' ')).not.toMatch(/spaiq|gorit/i);
    expect(comumPlan?.perks.map((p) => p.text).join(' ')).not.toMatch(/spaiq|gorit/i);
    expect(raroPlan?.perks.find((p) => /spaiq.*gorit/i.test(p.text))?.isNewAtTier).toBe(true);
    expect(epicoPlan?.perks.some((p) => /spaiq.*gorit/i.test(p.text))).toBe(true);
    expect(lendarioPlan?.perks.some((p) => /spaiq.*gorit/i.test(p.text))).toBe(true);

    const row = CLUB_COMPARISON_ROWS.find((r) => /spaiq.*gorit/i.test(r.feature));
    expect(row).toEqual({
      feature: 'Parcerias acadêmicas Spaiq & Gorit PRO',
      comum: false,
      raro: true,
      epico: true,
      lendario: true,
    });
  });

  it('includes digital student ID card benefit starting from Comum tier across all plans', () => {
    for (const tier of ['comum', 'raro', 'epico', 'lendario'] as const) {
      const plan = CLUB_PLANS.find((p) => p.tier === tier);
      expect(plan?.perks.some((p) => /carteirinha de estudante/i.test(p.text))).toBe(true);
    }
    const comumPlan = CLUB_PLANS.find((p) => p.tier === 'comum');
    expect(comumPlan?.perks.find((p) => /carteirinha de estudante/i.test(p.text))?.isNewAtTier).toBe(true);

    const cardRow = CLUB_COMPARISON_ROWS.find((r) => /carteirinha de estudante/i.test(r.feature));
    expect(cardRow).toEqual({
      feature: 'Carteirinha de Estudante Digital com QR Code (FURB)',
      comum: true,
      raro: true,
      epico: true,
      lendario: true,
    });
  });

  it('maps active club tiers to deterministic numeric codes 0..4', () => {
    expect(getMembershipTierCode('none', true)).toBe(0);
    expect(getMembershipTierCode('comum', false)).toBe(0);
    expect(getMembershipTierCode('lendario', false)).toBe(0);
    expect(getMembershipTierCode('comum', true)).toBe(1);
    expect(getMembershipTierCode('raro', true)).toBe(2);
    expect(getMembershipTierCode('epico', true)).toBe(3);
    expect(getMembershipTierCode('lendario', true)).toBe(4);
  });

  it('applies custom clubConfig prices, discounts, perks and comparison rows on client and server', () => {
    const customConfig = buildDefaultClubConfig();
    customConfig.plans.comum.monthlyCents = 590;
    customConfig.plans.comum.semesterCents = 3200;
    customConfig.plans.comum.benefitsConfig = {
      shopDiscountPercent: 15,
      regularEventDiscountPercent: 25,
      secimedDiscountPercent: 20,
    };
    customConfig.plans.raro.benefitsConfig = {
      shopDiscountPercent: 20,
      regularEventDiscountPercent: 50,
      secimedDiscountPercent: 100,
    };
    customConfig.plans.comum.perks = [{ text: 'Benefício personalizado', icon: 'star', isNewAtTier: true }];
    customConfig.comparisonRows = [
      { feature: 'Benefício customizado', comum: '15% off', raro: true, epico: true, lendario: true },
    ];

    expect(getPlanPriceCents('comum', 'mensal', customConfig)).toBe(590);
    expect(getPlanPriceCents('comum', 'semestral', customConfig)).toBe(3200);
    expect(calculateShopPrice(10000, 'comum', true, customConfig)).toEqual({
      totalCents: 8500,
      discountCents: 1500,
    });
    expect(calculateEventTicketPrice(4000, coffeeEvent, 'comum', true, customConfig).finalCents).toBe(3000);
    expect(calculateEventTicketPrice(6000, secimedEvent, 'comum', true, customConfig).finalCents).toBe(4800);
    expect(calculateEventTicketPrice(4000, coffeeEvent, 'raro', true, customConfig).finalCents).toBe(2000);
    expect(calculateEventTicketPrice(6000, secimedEvent, 'raro', true, customConfig).finalCents).toBe(0);

    expect(resolveClubPlans(customConfig).find((p) => p.tier === 'comum')?.perks[0].text).toBe(
      'Benefício personalizado',
    );
    expect(resolveClubComparisonRows(customConfig)).toHaveLength(1);

    // Espelho no servidor (Cloud Functions)
    const serverConfig = normalizeServerClubConfig(customConfig as unknown as Record<string, unknown>);
    expect(computeShopPricing(10000, 'comum', true, serverConfig)).toEqual({
      totalCents: 8500,
      discountCents: 1500,
    });
    expect(computeEventPricing(4000, coffeeEvent, 'raro', true, serverConfig).finalCents).toBe(2000);
    expect(computeEventPricing(6000, secimedEvent, 'raro', true, serverConfig).finalCents).toBe(0);
  });

  it('preserves grandfathered price for active subscribers and charges new price for new/canceled/expired returns', () => {
    const now = new Date('2026-12-17T12:00:00.000Z').getTime();
    const updatedConfig = buildDefaultClubConfig();
    updatedConfig.plans.comum.monthlyCents = 990;
    updatedConfig.plans.comum.semesterCents = 5500;
    const serverConfig = normalizeServerClubConfig(updatedConfig as unknown as Record<string, unknown>);

    // 1. Nova assinatura (nunca assinou) -> preço novo
    expect(resolveSubscriberPlanPrice('comum', 'mensal', null, updatedConfig, now)).toEqual({
      priceCents: 990,
      isGrandfathered: false,
      currentConfigPriceCents: 990,
    });
    expect(resolveServerCheckoutMembershipPrice('comum', 'mensal', null, false, serverConfig)).toEqual({
      unitAmount: 990,
      isGrandfathered: false,
    });

    // 2. Assinante ativo legado (sem membershipPriceCents gravado) no mesmo plano/ciclo -> preço antigo legado (350)
    const legacyActive = {
      membershipActive: true,
      membershipTier: 'comum' as const,
      membershipCycle: 'mensal' as const,
      membershipValidUntil: '2027-01-17T12:00:00.000Z',
    };
    expect(resolveSubscriberPlanPrice('comum', 'mensal', legacyActive, updatedConfig, now)).toEqual({
      priceCents: 350,
      isGrandfathered: true,
      currentConfigPriceCents: 990,
    });
    expect(resolveServerCheckoutMembershipPrice('comum', 'mensal', legacyActive, true, serverConfig)).toEqual({
      unitAmount: 350,
      isGrandfathered: true,
    });

    // 3. Assinante ativo com valor travado customizado (ex. 450) -> mantém 450
    const lockedActive = {
      membershipActive: true,
      membershipTier: 'comum' as const,
      membershipCycle: 'mensal' as const,
      membershipPriceCents: 450,
      membershipValidUntil: '2027-01-17T12:00:00.000Z',
    };
    expect(resolveSubscriberPlanPrice('comum', 'mensal', lockedActive, updatedConfig, now)).toEqual({
      priceCents: 450,
      isGrandfathered: true,
      currentConfigPriceCents: 990,
    });
    expect(resolveServerCheckoutMembershipPrice('comum', 'mensal', lockedActive, true, serverConfig)).toEqual({
      unitAmount: 450,
      isGrandfathered: true,
    });

    // 4. Assinante ativo trocando de ciclo (mensal -> semestral) -> paga o novo preço semestral (5500)
    expect(resolveSubscriberPlanPrice('comum', 'semestral', lockedActive, updatedConfig, now)).toEqual({
      priceCents: 5500,
      isGrandfathered: false,
      currentConfigPriceCents: 5500,
    });
    expect(resolveServerCheckoutMembershipPrice('comum', 'semestral', lockedActive, true, serverConfig)).toEqual({
      unitAmount: 5500,
      isGrandfathered: false,
    });

    // 5. Quem assinou, cancelou e voltou -> paga o novo preço (990)
    const canceledUser = {
      membershipActive: false,
      membershipTier: 'none' as const,
      membershipCycle: null,
      membershipPriceCents: null,
      membershipValidUntil: null,
    };
    expect(resolveSubscriberPlanPrice('comum', 'mensal', canceledUser, updatedConfig, now)).toEqual({
      priceCents: 990,
      isGrandfathered: false,
      currentConfigPriceCents: 990,
    });
    expect(resolveServerCheckoutMembershipPrice('comum', 'mensal', canceledUser, false, serverConfig)).toEqual({
      unitAmount: 990,
      isGrandfathered: false,
    });

    // 6. Assinatura expirada voltando -> paga o novo preço (990)
    const expiredUser = {
      membershipActive: true,
      membershipTier: 'comum' as const,
      membershipCycle: 'mensal' as const,
      membershipPriceCents: 350,
      membershipValidUntil: '2026-11-01T00:00:00.000Z',
    };
    expect(resolveSubscriberPlanPrice('comum', 'mensal', expiredUser, updatedConfig, now)).toEqual({
      priceCents: 990,
      isGrandfathered: false,
      currentConfigPriceCents: 990,
    });
    expect(resolveServerCheckoutMembershipPrice('comum', 'mensal', expiredUser, false, serverConfig)).toEqual({
      unitAmount: 990,
      isGrandfathered: false,
    });
  });

  it('sanitizes out-of-range prices and percentages safely via normalizeClubConfig', () => {
    const broken = {
      plans: {
        comum: {
          tier: 'comum' as const,
          name: '   ',
          levelLabel: 'Nível 1',
          tagline: 'Desc',
          monthlyCents: 10, // abaixo do mínimo Stripe (50) -> cai no fallback 350
          semesterCents: 9_999_999, // acima do máximo -> cai no fallback 2000
          benefitsConfig: {
            shopDiscountPercent: 180,
            regularEventDiscountPercent: -5,
            secimedDiscountPercent: 50,
          },
          perks: [],
        },
      },
    };
    const normalized = normalizeClubConfig(broken as unknown as Parameters<typeof normalizeClubConfig>[0]);
    expect(normalized.plans.comum.name).toBe('Comum');
    expect(normalized.plans.comum.monthlyCents).toBe(350);
    expect(normalized.plans.comum.semesterCents).toBe(2000);
    expect(normalized.plans.comum.benefitsConfig).toEqual({
      shopDiscountPercent: 100,
      regularEventDiscountPercent: 0,
      secimedDiscountPercent: 50,
    });
    expect(normalized.plans.comum.perks.length).toBeGreaterThan(0);
  });

  it('repeats perks marked with cascadeToHigherTiers in more expensive tiers without highlight', () => {
    const config = buildDefaultClubConfig();
    config.plans.comum.perks = [
      { text: 'Benefício cascata do Comum', icon: 'star', isNewAtTier: true, cascadeToHigherTiers: true },
      { text: 'Benefício só do Comum', icon: 'badge', isNewAtTier: true },
    ];
    config.plans.raro.perks = [
      { text: 'Benefício exclusivo Raro', icon: 'bolt', isNewAtTier: true, cascadeToHigherTiers: true },
    ];
    config.plans.epico.perks = [
      { text: 'Benefício exclusivo Épico', icon: 'diamond', isNewAtTier: true },
    ];
    config.plans.lendario.perks = [
      { text: 'Benefício exclusivo Lendário', icon: 'workspace_premium', isNewAtTier: true },
    ];

    const resolved = resolveClubPlans(config);
    const comum = resolved.find((p) => p.tier === 'comum')!;
    const raro = resolved.find((p) => p.tier === 'raro')!;
    const epico = resolved.find((p) => p.tier === 'epico')!;
    const lendario = resolved.find((p) => p.tier === 'lendario')!;

    expect(comum.perks).toHaveLength(2);
    expect(raro.perks.map((p) => p.text)).toEqual([
      'Benefício exclusivo Raro',
      'Benefício cascata do Comum',
    ]);
    expect(raro.perks[1].isNewAtTier).toBe(false);

    expect(epico.perks.map((p) => p.text)).toEqual([
      'Benefício exclusivo Épico',
      'Benefício exclusivo Raro',
      'Benefício cascata do Comum',
    ]);
    expect(epico.perks[1].isNewAtTier).toBe(false);
    expect(epico.perks[2].isNewAtTier).toBe(false);

    expect(lendario.perks.map((p) => p.text)).toEqual([
      'Benefício exclusivo Lendário',
      'Benefício exclusivo Raro',
      'Benefício cascata do Comum',
    ]);
    expect(lendario.perks[1].isNewAtTier).toBe(false);
    expect(lendario.perks[2].isNewAtTier).toBe(false);
  });

  it('preserves legacy and contracted benefits for active subscribers when management reduces discounts in /back', () => {
    const now = Date.parse('2026-11-15T12:00:00.000Z');
    const downgradedConfig = buildDefaultClubConfig();
    downgradedConfig.plans.epico.benefitsConfig = {
      shopDiscountPercent: 5,
      regularEventDiscountPercent: 50,
      secimedDiscountPercent: 25,
    };

    const legacyEpicoSubscriber = {
      membershipActive: true,
      membershipTier: 'epico' as const,
      membershipValidUntil: '2027-01-17T12:00:00.000Z',
    };

    // Sem snapshot salvo, garante os percentuais do plano Épico legado (10% lojinha, 100% eventos, 100% SECIMED)
    expect(resolveSubscriberBenefitsConfig('epico', legacyEpicoSubscriber, downgradedConfig, now)).toEqual({
      shopDiscountPercent: 10,
      regularEventDiscountPercent: 100,
      secimedDiscountPercent: 100,
    });
    expect(calculateShopPrice(10000, 'epico', true, downgradedConfig, legacyEpicoSubscriber)).toEqual({
      totalCents: 9000,
      discountCents: 1000,
    });
    expect(calculateEventTicketPrice(6500, secimedEvent, 'epico', true, downgradedConfig, legacyEpicoSubscriber).finalCents).toBe(0);

    // Se a gestão aumentar o desconto (ex.: 20% na lojinha), o assinante também recebe o maior benefício
    const upgradedConfig = buildDefaultClubConfig();
    upgradedConfig.plans.epico.benefitsConfig = {
      shopDiscountPercent: 20,
      regularEventDiscountPercent: 50,
      secimedDiscountPercent: 25,
    };
    expect(resolveSubscriberBenefitsConfig('epico', legacyEpicoSubscriber, upgradedConfig, now)).toEqual({
      shopDiscountPercent: 20,
      regularEventDiscountPercent: 100,
      secimedDiscountPercent: 100,
    });

    // Backend (functions/src/pricing.ts) espelha a mesma proteção
    const serverDowngraded = normalizeServerClubConfig(downgradedConfig as unknown as Record<string, unknown>);
    expect(resolveServerSubscriberBenefitsConfig('epico', true, serverDowngraded, legacyEpicoSubscriber)).toEqual({
      shopDiscountPercent: 10,
      regularEventDiscountPercent: 100,
      secimedDiscountPercent: 100,
    });
    expect(computeShopPricing(10000, 'epico', true, serverDowngraded, legacyEpicoSubscriber)).toEqual({
      totalCents: 9000,
      discountCents: 1000,
    });
    expect(computeEventPricing(6500, secimedEvent, 'epico', true, serverDowngraded, legacyEpicoSubscriber).finalCents).toBe(0);
  });
});
