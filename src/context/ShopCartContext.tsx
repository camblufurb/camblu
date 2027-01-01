import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { calculateShopPrice, resolveSubscriberBenefitsConfig } from '../lib/clubPricing';
import { calculateEnergyPackPricing, ENERGY_PACK_PRODUCT_ID } from '../lib/energyPack';
import { API_BASE_URL, getAuthHeaders } from '../lib/firebase';
import { logError, logInfo } from '../lib/logger';
import { isSafeCheckoutRedirectUrl } from '../lib/validators';
import { useAppData } from './AppDataContext';
import { useAuth } from './AuthContext';
import { useToast } from '../components/ToastProvider';
import type {
  EnergyPackConfig,
  EnergyPackOrderMeta,
  ShopOrder,
  ShopOrderItem,
  ShopProduct,
} from '../types/domain';

export interface CartEntry {
  product: ShopProduct;
  size: string;
  colorName?: string;
  extraOptionSelected?: boolean;
  energyPackMeta?: EnergyPackOrderMeta;
  quantity: number;
}

export function getCartEntryUnitPriceCents(entry: CartEntry): number {
  if (entry.energyPackMeta) {
    return entry.product.priceCents;
  }
  const extraCents =
    entry.extraOptionSelected && entry.product.extraOption?.enabled
      ? entry.product.extraOption.priceCents
      : 0;
  return entry.product.priceCents + extraCents;
}

const CART_STORAGE_KEY = 'camblu.shop_cart.v1';

export interface CheckoutCallbacks {
  demoDelayMs?: number;
  silentToast?: boolean;
  onConfirmed?: (order: ShopOrder) => void;
  onError?: (message: string) => void;
}

interface ShopCartContextValue {
  cart: CartEntry[];
  cartOpen: boolean;
  setCartOpen: (open: boolean) => void;
  paymentMethod: 'stripe_pix' | 'stripe_card';
  setPaymentMethod: (method: 'stripe_pix' | 'stripe_card') => void;
  submitting: boolean;
  totalItemsCount: number;
  subtotalCents: number;
  discountCents: number;
  discountPercent: number;
  totalCents: number;
  addToCart: (product: ShopProduct, size: string, colorName?: string, extraOptionSelected?: boolean) => boolean;
  addEnergyPackToCart: (meta: EnergyPackOrderMeta, config: EnergyPackConfig) => boolean;
  updateQuantity: (
    productId: string,
    size: string,
    colorName: string | undefined,
    delta: number,
    extraOptionSelected?: boolean,
  ) => void;
  removeFromCart: (
    productId: string,
    size: string,
    colorName?: string,
    extraOptionSelected?: boolean,
  ) => void;
  clearCart: () => void;
  checkout: (onRequireProfile: () => void, callbacks?: CheckoutCallbacks) => Promise<void>;
}

const ShopCartContext = createContext<ShopCartContextValue | null>(null);

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function ShopCartProvider({ children }: { children: React.ReactNode }) {
  const { addOrder, clubConfig } = useAppData();
  const { profile, signInWithGoogle, isDemoMode } = useAuth();
  const { notify } = useToast();

  const [cart, setCart] = useState<CartEntry[]>(() => loadJson<CartEntry[]>(CART_STORAGE_KEY, []));
  const [cartOpen, setCartOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'stripe_pix' | 'stripe_card'>('stripe_pix');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // Ignora erros de cota de armazenamento
    }
  }, [cart]);

  const subtotalCents = cart.reduce((acc, item) => acc + getCartEntryUnitPriceCents(item) * item.quantity, 0);
  const { totalCents, discountCents } = calculateShopPrice(
    subtotalCents,
    profile?.membershipTier || 'none',
    Boolean(profile?.membershipActive),
    clubConfig,
    profile,
  );
  const discountPercent =
    profile?.membershipActive && profile.membershipTier !== 'none'
      ? resolveSubscriberBenefitsConfig(profile.membershipTier, profile, clubConfig).shopDiscountPercent
      : 0;
  const totalItemsCount = cart.reduce((acc, item) => acc + item.quantity, 0);

  const addToCart = (
    product: ShopProduct,
    size: string,
    colorName?: string,
    extraOptionSelected?: boolean,
  ): boolean => {
    const sizeInfo = product.sizes.find((s) => s.size === size);
    if (!sizeInfo || sizeInfo.stock <= 0) {
      notify('Tamanho sem estoque no momento.', 'error');
      return false;
    }
    const useExtra = Boolean(extraOptionSelected && product.extraOption?.enabled);

    setCart((prev) => {
      const idx = prev.findIndex(
        (i) =>
          i.product.id === product.id &&
          i.size === size &&
          (i.colorName || '') === (colorName || '') &&
          Boolean(i.extraOptionSelected) === useExtra,
      );
      if (idx >= 0) {
        const copy = [...prev];
        const nextQty = Math.min(sizeInfo.stock, copy[idx].quantity + 1);
        copy[idx] = { ...copy[idx], quantity: nextQty };
        return copy;
      }
      return [...prev, { product, size, colorName, extraOptionSelected: useExtra, quantity: 1 }];
    });

    const variantLabel = colorName ? `${size} · ${colorName}` : size;
    const extraSuffix = useExtra
      ? ` + ${product.extraOption?.type === 'fast_delivery' ? 'Entrega rápida' : product.extraOption?.label || 'Adicional'}`
      : '';
    notify(`${product.name} (${variantLabel}${extraSuffix}) adicionado à sacola!`);
    return true;
  };

  const addEnergyPackToCart = (meta: EnergyPackOrderMeta, config: EnergyPackConfig): boolean => {
    if (!config.enabled) {
      notify('O Fardo de Energético está temporariamente indisponível.', 'error');
      return false;
    }
    if (meta.totalCans <= 0 || meta.flavors.length === 0) {
      notify('Adicione pelo menos uma latinha ao engradado.', 'info');
      return false;
    }

    const breakdown = calculateEnergyPackPricing(config, meta.size, meta.totalCans, meta.fastPickup);
    const sizeLabel = `${meta.size === '473ml' ? '473 mL' : '269 mL'} (${meta.totalCans} un.)`;
    const flavorSummary = meta.flavors.map((f) => `${f.quantity}x ${f.flavorName}`).join(', ');

    const syntheticProduct: ShopProduct = {
      id: ENERGY_PACK_PRODUCT_ID,
      slug: 'fardo-de-energetico',
      name: config.title,
      description: config.subtitle,
      priceCents: breakdown.finalCents,
      images: [],
      sizes: [{ size: sizeLabel, stock: 20 }],
      category: 'Energéticos',
      active: true,
      ...(meta.fastPickup && config.fastPickupEnabled
        ? {
            extraOption: {
              enabled: true,
              type: 'fast_delivery',
              label: `Retirada rápida (até ${config.fastPickupDays} dias)`,
              deliveryDays: config.fastPickupDays,
              priceCents: breakdown.fastPickupCents,
            },
          }
        : {}),
    };

    const resolvedMeta: EnergyPackOrderMeta = {
      ...meta,
      unitPriceCents: breakdown.unitPriceCents,
      packDiscountPercent: breakdown.packDiscountPercent,
      packDiscountCents: breakdown.packDiscountCents,
      fastPickup: meta.fastPickup && config.fastPickupEnabled,
      fastPickupDays: meta.fastPickup && config.fastPickupEnabled ? config.fastPickupDays : undefined,
      fastPickupPriceCents: meta.fastPickup && config.fastPickupEnabled ? breakdown.fastPickupCents : undefined,
      deliveryDayOfMonth: config.deliveryDayOfMonth,
    };

    setCart((prev) => {
      const idx = prev.findIndex(
        (i) =>
          i.product.id === ENERGY_PACK_PRODUCT_ID &&
          i.size === sizeLabel &&
          (i.colorName || '') === flavorSummary &&
          Boolean(i.extraOptionSelected) === resolvedMeta.fastPickup,
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = {
          ...copy[idx],
          quantity: Math.min(20, copy[idx].quantity + 1),
          product: syntheticProduct,
          energyPackMeta: resolvedMeta,
        };
        return copy;
      }
      return [
        ...prev,
        {
          product: syntheticProduct,
          size: sizeLabel,
          colorName: flavorSummary,
          extraOptionSelected: resolvedMeta.fastPickup,
          energyPackMeta: resolvedMeta,
          quantity: 1,
        },
      ];
    });

    notify(
      `${config.title} (${sizeLabel}${breakdown.discountUnlocked ? ` · ${breakdown.packDiscountPercent}% OFF` : ''}) adicionado à sacola!`,
    );
    return true;
  };

  const updateQuantity = (
    productId: string,
    size: string,
    colorName: string | undefined,
    delta: number,
    extraOptionSelected?: boolean,
  ) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (
            item.product.id !== productId ||
            item.size !== size ||
            (item.colorName || '') !== (colorName || '') ||
            Boolean(item.extraOptionSelected) !== Boolean(extraOptionSelected)
          ) {
            return item;
          }
          const maxStock = item.product.sizes.find((s) => s.size === size)?.stock ?? 99;
          const nextQty = Math.min(maxStock, item.quantity + delta);
          return nextQty <= 0 ? null : { ...item, quantity: nextQty };
        })
        .filter((x): x is CartEntry => Boolean(x)),
    );
  };

  const removeFromCart = (
    productId: string,
    size: string,
    colorName?: string,
    extraOptionSelected?: boolean,
  ) => {
    setCart((prev) =>
      prev.filter(
        (x) =>
          !(
            x.product.id === productId &&
            x.size === size &&
            (x.colorName || '') === (colorName || '') &&
            Boolean(x.extraOptionSelected) === Boolean(extraOptionSelected)
          ),
      ),
    );
  };

  const checkout = async (onRequireProfile: () => void, callbacks?: CheckoutCallbacks) => {
    if (cart.length === 0) return;
    if (!profile) {
      await signInWithGoogle(isDemoMode ? 'student' : undefined);
      return;
    }
    if (!profile.profileCompleted) {
      notify('Complete seu WhatsApp e CPF no Perfil antes de finalizar a compra.', 'info');
      setCartOpen(false);
      onRequireProfile();
      return;
    }

    setSubmitting(true);
    try {
      const orderItems: ShopOrderItem[] = cart.map((c) => {
        if (c.energyPackMeta) {
          return {
            productId: ENERGY_PACK_PRODUCT_ID,
            productName: c.product.name,
            size: c.size,
            ...(c.colorName ? { colorName: c.colorName } : {}),
            quantity: c.quantity,
            unitPriceCents: c.product.priceCents,
            ...(c.energyPackMeta.fastPickup
              ? {
                  extraOptionSelected: true,
                  extraOptionLabel: `Retirada rápida (até ${c.energyPackMeta.fastPickupDays ?? 5} dias)`,
                  extraOptionDays: c.energyPackMeta.fastPickupDays ?? 5,
                  extraOptionPriceCents: c.energyPackMeta.fastPickupPriceCents ?? 0,
                }
              : {}),
            energyPackMeta: c.energyPackMeta,
          };
        }
        const extraEnabled = Boolean(c.extraOptionSelected && c.product.extraOption?.enabled);
        const extraPriceCents = extraEnabled ? c.product.extraOption!.priceCents : 0;
        return {
          productId: c.product.id,
          productName: c.product.name,
          size: c.size,
          ...(c.colorName ? { colorName: c.colorName } : {}),
          quantity: c.quantity,
          unitPriceCents: c.product.priceCents + extraPriceCents,
          ...(extraEnabled
            ? {
                extraOptionSelected: true,
                extraOptionLabel:
                  c.product.extraOption!.type === 'fast_delivery'
                    ? 'Entrega rápida'
                    : c.product.extraOption!.label || 'Adicional',
                extraOptionDays: c.product.extraOption!.deliveryDays,
                extraOptionPriceCents: extraPriceCents,
              }
            : {}),
        };
      });

      const selectedColorNotes = cart
        .filter((c) => c.colorName)
        .map((c) => `${c.product.name} (${c.size}): ${c.colorName}`)
        .join(' | ');

      if (!isDemoMode) {
        logInfo('Checkout', 'Iniciando checkout da Lojinha via /api/checkout/shop', {
          itemsCount: orderItems.length,
          paymentMethod,
        });
        const res = await fetch(`${API_BASE_URL}/checkout/shop`, {
          method: 'POST',
          headers: await getAuthHeaders(),
          body: JSON.stringify({
            items: orderItems,
            paymentMethod,
          }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error((payload as { error?: string }).error || `Falha HTTP ${res.status} ao criar sessão de checkout.`);
        }
        const data = (await res.json()) as { checkoutUrl?: string };
        if (data.checkoutUrl) {
          if (!isSafeCheckoutRedirectUrl(data.checkoutUrl)) {
            throw new Error('URL de pagamento inválida recebida do servidor.');
          }
          logInfo('Checkout', 'Sessão Stripe Lojinha criada; redirecionando para pagamento');
          window.location.href = data.checkoutUrl;
          return;
        }
        throw new Error('Sessão de pagamento não retornada pelo servidor.');
      }

      if (callbacks?.demoDelayMs && callbacks.demoDelayMs > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, callbacks.demoDelayMs));
      }

      const newOrder: ShopOrder = {
        id: `ord-${Date.now().toString(36)}`,
        buyerUid: profile.uid,
        buyerName: profile.name,
        buyerEmail: profile.email,
        buyerPhone: profile.phone,
        items: orderItems,
        subtotalCents,
        discountCents,
        totalCents,
        paymentMethod,
        paymentStatus: 'paid',
        delivered: false,
        notes: selectedColorNotes || undefined,
        createdAt: new Date().toISOString(),
      };
      await addOrder(newOrder);
      setCart([]);
      setCartOpen(false);
      if (!callbacks?.silentToast) {
        notify('Pedido confirmado! A equipe do CAMBLU combinará a entrega pelo WhatsApp.');
      }
      callbacks?.onConfirmed?.(newOrder);
    } catch (err) {
      logError('Checkout', 'ShopCartContext.checkout -> POST /api/checkout/shop', err, { paymentMethod });
      const msg = err instanceof Error ? err.message : 'Erro ao processar pedido da Lojinha.';
      if (!callbacks?.silentToast) {
        notify(msg, 'error');
      }
      callbacks?.onError?.(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const clearCart = useCallback(() => setCart([]), []);

  return (
    <ShopCartContext.Provider
      value={{
        cart,
        cartOpen,
        setCartOpen,
        paymentMethod,
        setPaymentMethod,
        submitting,
        totalItemsCount,
        subtotalCents,
        discountCents,
        discountPercent,
        totalCents,
        addToCart,
        addEnergyPackToCart,
        updateQuantity,
        removeFromCart,
        clearCart,
        checkout,
      }}
    >
      {children}
    </ShopCartContext.Provider>
  );
}

export function useShopCart(): ShopCartContextValue {
  const ctx = useContext(ShopCartContext);
  if (!ctx) throw new Error('useShopCart must be used inside ShopCartProvider');
  return ctx;
}
