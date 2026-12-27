export type ServerEnergyCanSize = '473ml' | '269ml';

export const SERVER_ENERGY_PACK_PRODUCT_ID = 'energy-pack';

export interface ServerEnergyFlavorItem {
  id: string;
  name: string;
  sizes: ServerEnergyCanSize[];
  active: boolean;
}

export interface ServerEnergySizeTierConfig {
  unitPriceCents: number;
  discountThreshold: number;
  discountPercent: number;
}

export interface ServerEnergyPackConfig {
  enabled: boolean;
  title: string;
  deliveryDayOfMonth: number;
  fastPickupEnabled: boolean;
  fastPickupDays: number;
  fastPickupPriceCents: number;
  sizes: Record<ServerEnergyCanSize, ServerEnergySizeTierConfig>;
  flavors: ServerEnergyFlavorItem[];
}

export const DEFAULT_SERVER_ENERGY_PACK_CONFIG: ServerEnergyPackConfig = {
  enabled: true,
  title: 'Fardo de Energético',
  deliveryDayOfMonth: 10,
  fastPickupEnabled: true,
  fastPickupDays: 5,
  fastPickupPriceCents: 500,
  sizes: {
    '473ml': { unitPriceCents: 725, discountThreshold: 6, discountPercent: 12 },
    '269ml': { unitPriceCents: 689, discountThreshold: 12, discountPercent: 12 },
  },
  flavors: [
    { id: 'elev-tradicional', name: 'Tradicional', sizes: ['473ml', '269ml'], active: true },
    { id: 'elev-coco-acai', name: 'Coco e Açaí', sizes: ['473ml', '269ml'], active: true },
    { id: 'elev-tropical', name: 'Tropical', sizes: ['473ml', '269ml'], active: true },
    { id: 'elev-maca-verde', name: 'Maçã Verde', sizes: ['473ml', '269ml'], active: true },
    { id: 'elev-zero-acucar', name: 'Zero Açúcar', sizes: ['473ml', '269ml'], active: true },
    { id: 'elev-guarana-maracuja', name: 'Guaraná e Maracujá', sizes: ['473ml', '269ml'], active: true },
  ],
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

export function normalizeServerEnergyPackConfig(
  raw?: Record<string, unknown> | null,
): ServerEnergyPackConfig {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_SERVER_ENERGY_PACK_CONFIG;
  }

  const rawSizes = (raw.sizes && typeof raw.sizes === 'object' ? raw.sizes : {}) as Record<
    string,
    Record<string, unknown> | undefined
  >;

  const normalizeTier = (
    incoming: Record<string, unknown> | undefined,
    fallback: ServerEnergySizeTierConfig,
  ): ServerEnergySizeTierConfig => ({
    unitPriceCents: clampInt(incoming?.unitPriceCents, 50, 100_000, fallback.unitPriceCents),
    discountThreshold: clampInt(incoming?.discountThreshold, 1, 100, fallback.discountThreshold),
    discountPercent: clampInt(incoming?.discountPercent, 0, 90, fallback.discountPercent),
  });

  const rawFlavors = Array.isArray(raw.flavors) ? raw.flavors : DEFAULT_SERVER_ENERGY_PACK_CONFIG.flavors;
  const flavors: ServerEnergyFlavorItem[] = rawFlavors
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
    .slice(0, 30)
    .map((f) => {
      const validSizes = Array.isArray(f.sizes)
        ? f.sizes.filter((s): s is ServerEnergyCanSize => s === '473ml' || s === '269ml')
        : (['473ml', '269ml'] as ServerEnergyCanSize[]);
      return {
        id: String(f.id || '').trim().slice(0, 64),
        name: String(f.name || '').trim().slice(0, 80),
        sizes: validSizes.length > 0 ? validSizes : (['473ml', '269ml'] as ServerEnergyCanSize[]),
        active: f.active !== false,
      };
    })
    .filter((f) => Boolean(f.id && f.name));

  return {
    enabled: raw.enabled !== false,
    title:
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 120)
        : DEFAULT_SERVER_ENERGY_PACK_CONFIG.title,
    deliveryDayOfMonth: clampInt(raw.deliveryDayOfMonth, 1, 28, 10),
    fastPickupEnabled: raw.fastPickupEnabled !== false,
    fastPickupDays: clampInt(raw.fastPickupDays, 1, 30, 5),
    fastPickupPriceCents: clampInt(raw.fastPickupPriceCents, 0, 100_000, 500),
    sizes: {
      '473ml': normalizeTier(rawSizes['473ml'], DEFAULT_SERVER_ENERGY_PACK_CONFIG.sizes['473ml']),
      '269ml': normalizeTier(rawSizes['269ml'], DEFAULT_SERVER_ENERGY_PACK_CONFIG.sizes['269ml']),
    },
    flavors,
  };
}

export interface IncomingEnergyPackMeta {
  size?: string;
  flavors?: Array<{ flavorId?: string; flavorName?: string; quantity?: number }>;
  fastPickup?: boolean;
}

export interface ResolvedEnergyPackOrderItem {
  productId: string;
  productName: string;
  size: string;
  colorName: string;
  quantity: number;
  unitPriceCents: number;
  extraOptionSelected?: boolean;
  extraOptionLabel?: string;
  extraOptionDays?: number;
  extraOptionPriceCents?: number;
  energyPackMeta: {
    size: ServerEnergyCanSize;
    totalCans: number;
    flavors: Array<{ flavorId: string; flavorName: string; quantity: number }>;
    unitPriceCents: number;
    packDiscountPercent: number;
    packDiscountCents: number;
    fastPickup: boolean;
    fastPickupDays?: number;
    fastPickupPriceCents?: number;
    deliveryDayOfMonth: number;
  };
}

/**
 * Valida e calcula autoritativamente um item "Fardo de Energético" no checkout do servidor.
 */
export function resolveServerEnergyPackItem(
  config: ServerEnergyPackConfig,
  meta: IncomingEnergyPackMeta | undefined,
  packQuantity: number,
): ResolvedEnergyPackOrderItem {
  if (!config.enabled) {
    throw new Error('O sistema de Fardo de Energético está temporariamente desativado.');
  }
  const size = meta?.size === '269ml' ? '269ml' : meta?.size === '473ml' ? '473ml' : null;
  if (!size) {
    throw new Error('Tamanho de lata inválido para o Fardo de Energético.');
  }

  const rawFlavors = Array.isArray(meta?.flavors) ? meta.flavors : [];
  if (rawFlavors.length === 0 || rawFlavors.length > 30) {
    throw new Error('Selecione ao menos um sabor no seu Fardo de Energético.');
  }

  const flavorById = new Map(config.flavors.map((f) => [f.id, f]));
  const aggregated = new Map<string, { flavorId: string; flavorName: string; quantity: number }>();
  let totalCans = 0;

  for (const entry of rawFlavors) {
    const flavorId = String(entry?.flavorId || '').trim();
    const qty = Number(entry?.quantity);
    if (!flavorId || !Number.isInteger(qty) || qty < 1 || qty > 60) {
      throw new Error('Sabor ou quantidade inválida no Fardo de Energético.');
    }
    const configFlavor = flavorById.get(flavorId);
    if (!configFlavor || !configFlavor.active || !configFlavor.sizes.includes(size)) {
      throw new Error(`Sabor indisponível para o tamanho ${size}: ${entry?.flavorName || flavorId}`);
    }
    totalCans += qty;
    const prev = aggregated.get(flavorId);
    if (prev) {
      prev.quantity += qty;
    } else {
      aggregated.set(flavorId, { flavorId, flavorName: configFlavor.name, quantity: qty });
    }
  }

  if (totalCans < 1 || totalCans > 120) {
    throw new Error('Quantidade total de latinhas fora do limite permitido (1 a 120 por fardo).');
  }

  const tier = config.sizes[size];
  const grossCents = totalCans * tier.unitPriceCents;
  const discountUnlocked = totalCans >= tier.discountThreshold && tier.discountPercent > 0;
  const packDiscountPercent = discountUnlocked ? tier.discountPercent : 0;
  const packDiscountCents = discountUnlocked ? Math.round(grossCents * (tier.discountPercent / 100)) : 0;
  const netCansCents = Math.max(0, grossCents - packDiscountCents);

  const fastPickup = Boolean(meta?.fastPickup) && config.fastPickupEnabled;
  const fastPickupPriceCents = fastPickup ? Math.max(0, config.fastPickupPriceCents) : 0;
  const packTotalCents = netCansCents + fastPickupPriceCents;

  const resolvedFlavors = Array.from(aggregated.values());
  const flavorSummary = resolvedFlavors.map((f) => `${f.quantity}x ${f.flavorName}`).join(', ');
  const sizeLabel = `${size === '473ml' ? '473 mL' : '269 mL'} (${totalCans} un.)`;

  return {
    productId: SERVER_ENERGY_PACK_PRODUCT_ID,
    productName: config.title,
    size: sizeLabel,
    colorName: flavorSummary.slice(0, 180),
    quantity: packQuantity,
    unitPriceCents: packTotalCents,
    ...(fastPickup
      ? {
          extraOptionSelected: true,
          extraOptionLabel: `Retirada rápida (até ${config.fastPickupDays} dias)`,
          extraOptionDays: config.fastPickupDays,
          extraOptionPriceCents: fastPickupPriceCents,
        }
      : {}),
    energyPackMeta: {
      size,
      totalCans,
      flavors: resolvedFlavors,
      unitPriceCents: tier.unitPriceCents,
      packDiscountPercent,
      packDiscountCents,
      fastPickup,
      ...(fastPickup
        ? {
            fastPickupDays: config.fastPickupDays,
            fastPickupPriceCents,
          }
        : {}),
      deliveryDayOfMonth: config.deliveryDayOfMonth,
    },
  };
}
