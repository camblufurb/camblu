import type {
  EnergyCanSize,
  EnergyFlavorItem,
  EnergyPackConfig,
  EnergySizeTierConfig,
} from '../types/domain';

export const ENERGY_PACK_PRODUCT_ID = 'energy-pack';
export const ENERGY_PACK_ROUTE_SLUG = 'fardo-de-energetico';
export const FRUKI_IMAGE_BANK_URL = 'https://fruki.com.br/banco-de-imagens/';

export const DEFAULT_ENERGY_FLAVORS: EnergyFlavorItem[] = [
  {
    id: 'elev-tradicional',
    name: 'Tradicional',
    subtitle: 'Elev Sabor Original',
    sizes: ['473ml', '269ml'],
    image2dUrl: '/energy-pack/tradicional.webp',
    texture3dUrl: '',
    accentHex: '#334155',
    active: true,
  },
  {
    id: 'elev-coco-acai',
    name: 'Coco e Açaí',
    subtitle: 'Elev Coco & Açaí',
    sizes: ['473ml', '269ml'],
    image2dUrl: '/energy-pack/coco-acai.webp',
    texture3dUrl: '',
    accentHex: '#a855f7',
    active: true,
  },
  {
    id: 'elev-tropical',
    name: 'Tropical',
    subtitle: 'Elev Frutas Tropicais',
    sizes: ['473ml', '269ml'],
    image2dUrl: '/energy-pack/tropical.webp',
    texture3dUrl: '',
    accentHex: '#f59e0b',
    active: true,
  },
  {
    id: 'elev-maca-verde',
    name: 'Maçã Verde',
    subtitle: 'Elev Maçã Verde',
    sizes: ['473ml', '269ml'],
    image2dUrl: '/energy-pack/maca-verde.webp',
    texture3dUrl: '',
    accentHex: '#65a30d',
    active: true,
  },
  {
    id: 'elev-zero-acucar',
    name: 'Zero Açúcar',
    subtitle: 'Elev Zero Açúcares',
    sizes: ['473ml', '269ml'],
    image2dUrl: '/energy-pack/zero-acucar.webp',
    texture3dUrl: '',
    accentHex: '#2563eb',
    active: true,
  },
  {
    id: 'elev-guarana-maracuja',
    name: 'Guaraná e Maracujá',
    subtitle: 'Elev Guaraná & Maracujá',
    sizes: ['473ml', '269ml'],
    image2dUrl: '/energy-pack/guarana-maracuja.webp',
    texture3dUrl: '',
    accentHex: '#ea580c',
    active: true,
  },
];

export const DEFAULT_ENERGY_PACK_CONFIG: EnergyPackConfig = {
  enabled: true,
  title: 'Fardo de Energético',
  subtitle: 'Monte seu engradado sob medida com sabores variados, desconto progressivo e retirada no campus.',
  deliveryDayOfMonth: 10,
  fastPickupEnabled: true,
  fastPickupDays: 5,
  fastPickupPriceCents: 500,
  sizes: {
    '473ml': {
      unitPriceCents: 725,
      discountThreshold: 6,
      discountPercent: 12,
    },
    '269ml': {
      unitPriceCents: 689,
      discountThreshold: 12,
      discountPercent: 12,
    },
  },
  flavors: DEFAULT_ENERGY_FLAVORS,
  updatedAt: '2026-12-27T00:00:00.000Z',
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function normalizeSizeTier(
  raw: Partial<EnergySizeTierConfig> | undefined,
  fallback: EnergySizeTierConfig,
): EnergySizeTierConfig {
  return {
    unitPriceCents: clampInt(raw?.unitPriceCents, 50, 100_000, fallback.unitPriceCents),
    discountThreshold: clampInt(raw?.discountThreshold, 1, 100, fallback.discountThreshold),
    discountPercent: clampInt(raw?.discountPercent, 0, 90, fallback.discountPercent),
  };
}

export function normalizeEnergyPackConfig(raw?: Partial<EnergyPackConfig> | null): EnergyPackConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_ENERGY_PACK_CONFIG,
      sizes: {
        '473ml': { ...DEFAULT_ENERGY_PACK_CONFIG.sizes['473ml'] },
        '269ml': { ...DEFAULT_ENERGY_PACK_CONFIG.sizes['269ml'] },
      },
      flavors: DEFAULT_ENERGY_PACK_CONFIG.flavors.map((f) => ({ ...f, sizes: [...f.sizes] })),
    };
  }

  const rawFlavors = Array.isArray(raw.flavors) ? raw.flavors : DEFAULT_ENERGY_FLAVORS;
  const allLegacyEmpty =
    rawFlavors.length > 0 &&
    rawFlavors.every((f) => f && typeof f === 'object' && !String(f.image2dUrl || '').trim());
  const sourceFlavors = allLegacyEmpty ? DEFAULT_ENERGY_FLAVORS : rawFlavors;
  const flavors: EnergyFlavorItem[] = sourceFlavors
    .filter((f): f is EnergyFlavorItem => Boolean(f && typeof f === 'object' && typeof f.id === 'string' && typeof f.name === 'string'))
    .slice(0, 30)
    .map((f) => {
      const validSizes = Array.isArray(f.sizes)
        ? f.sizes.filter((s): s is EnergyCanSize => s === '473ml' || s === '269ml')
        : (['473ml', '269ml'] as EnergyCanSize[]);
      return {
        id: f.id.trim().slice(0, 64),
        name: f.name.trim().slice(0, 80),
        subtitle: typeof f.subtitle === 'string' ? f.subtitle.trim().slice(0, 100) : '',
        sizes: validSizes.length > 0 ? validSizes : ['473ml', '269ml'],
        image2dUrl: typeof f.image2dUrl === 'string' ? f.image2dUrl.trim() : '',
        texture3dUrl: typeof f.texture3dUrl === 'string' ? f.texture3dUrl.trim() : '',
        accentHex:
          typeof f.accentHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(f.accentHex.trim())
            ? f.accentHex.trim()
            : '#22c55e',
        active: f.active !== false,
      };
    });

  return {
    enabled: raw.enabled !== false,
    title:
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 120)
        : DEFAULT_ENERGY_PACK_CONFIG.title,
    subtitle:
      typeof raw.subtitle === 'string'
        ? raw.subtitle.trim().slice(0, 400)
        : DEFAULT_ENERGY_PACK_CONFIG.subtitle,
    deliveryDayOfMonth: clampInt(raw.deliveryDayOfMonth, 1, 28, DEFAULT_ENERGY_PACK_CONFIG.deliveryDayOfMonth),
    fastPickupEnabled: raw.fastPickupEnabled !== false,
    fastPickupDays: clampInt(raw.fastPickupDays, 1, 30, DEFAULT_ENERGY_PACK_CONFIG.fastPickupDays),
    fastPickupPriceCents: clampInt(raw.fastPickupPriceCents, 0, 100_000, DEFAULT_ENERGY_PACK_CONFIG.fastPickupPriceCents),
    sizes: {
      '473ml': normalizeSizeTier(raw.sizes?.['473ml'], DEFAULT_ENERGY_PACK_CONFIG.sizes['473ml']),
      '269ml': normalizeSizeTier(raw.sizes?.['269ml'], DEFAULT_ENERGY_PACK_CONFIG.sizes['269ml']),
    },
    flavors,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString(),
  };
}

export interface EnergyPackPriceBreakdown {
  unitPriceCents: number;
  totalCans: number;
  grossCents: number;
  discountThreshold: number;
  packDiscountPercent: number;
  discountUnlocked: boolean;
  remainingForDiscount: number;
  packDiscountCents: number;
  netCansCents: number;
  fastPickupCents: number;
  finalCents: number;
}

/**
 * Calcula o preço completo de um fardo de energético (sem desconto do Clube, que acumula na sacola).
 */
export function calculateEnergyPackPricing(
  config: EnergyPackConfig,
  size: EnergyCanSize,
  totalCans: number,
  fastPickup: boolean,
): EnergyPackPriceBreakdown {
  const tier = config.sizes[size] || DEFAULT_ENERGY_PACK_CONFIG.sizes[size];
  const safeCans = Math.max(0, Math.round(totalCans));
  const grossCents = safeCans * tier.unitPriceCents;
  const discountUnlocked = safeCans >= tier.discountThreshold && tier.discountPercent > 0;
  const packDiscountPercent = discountUnlocked ? tier.discountPercent : 0;
  const packDiscountCents = discountUnlocked ? Math.round(grossCents * (tier.discountPercent / 100)) : 0;
  const netCansCents = Math.max(0, grossCents - packDiscountCents);
  const fastPickupCents =
    fastPickup && config.fastPickupEnabled && safeCans > 0 ? Math.max(0, config.fastPickupPriceCents) : 0;

  return {
    unitPriceCents: tier.unitPriceCents,
    totalCans: safeCans,
    grossCents,
    discountThreshold: tier.discountThreshold,
    packDiscountPercent,
    discountUnlocked,
    remainingForDiscount: Math.max(0, tier.discountThreshold - safeCans),
    packDiscountCents,
    netCansCents,
    fastPickupCents,
    finalCents: netCansCents + fastPickupCents,
  };
}

const PT_MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

/** Retorna a próxima data de entrega mensal (ex.: "10 de janeiro") com base no dia configurado. */
export function getNextDeliveryDateLabel(dayOfMonth: number, now: Date = new Date()): string {
  const safeDay = Math.max(1, Math.min(28, Math.round(dayOfMonth || 10)));
  const currentDay = now.getDate();
  let month = now.getMonth();
  if (currentDay >= safeDay) {
    month = (month + 1) % 12;
  }
  return `${safeDay} de ${PT_MONTHS[month]}`;
}
