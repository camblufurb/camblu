import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { resolveProductIsolatedImage, useCartArc } from '../components/CartArcOverlay';
import { FloatingCartPill } from '../components/FloatingCartPill';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import {
  formatConfirmationTime,
  PaymentConfirmationDialog,
  type PaymentConfirmationPhase,
} from '../components/PaymentConfirmationDialog';
import { useAppData } from '../context/AppDataContext';
import { useAuth } from '../context/AuthContext';
import { useShopCart } from '../context/ShopCartContext';
import { useToast } from '../components/ToastProvider';
import { PAYMENT_METHOD_LABELS } from '../lib/adminStats';
import { calculateShopPrice } from '../lib/clubPricing';
import { ENERGY_PACK_ROUTE_SLUG } from '../lib/energyPack';
import { API_BASE_URL, isFirebaseConfigured } from '../lib/firebase';
import { getOrCreateIsolatedProductPng } from '../lib/isolatedProductCutout';
import { CAMBLU_CLEAN_CREST_URL, getProductSlug, selectHeroMosaicProducts } from '../lib/shopHelpers';
import { formatBrlFromCents } from '../lib/validators';
import { PRODUCTS_SEED } from '../data/catalogSeeds';
import type { ShopOrder, ShopProduct } from '../types/domain';

/**
 * Lojinha oficial do CAMBLU com destaque principal em mosaico de produtos,
 * vitrine assimétrica Material You Expressive, faixa fotográfica divisória
 * e catálogo completo com cartões clicáveis.
 */
export function ShopPage() {
  const { products, orders, clubConfig, energyPackConfig } = useAppData();
  const { profile } = useAuth();
  const { totalItemsCount, setCartOpen, clearCart, addToCart } = useShopCart();
  const { launchCartArc } = useCartArc();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [stripePopupOpen, setStripePopupOpen] = useState(false);
  const [stripePopupPhase, setStripePopupPhase] = useState<PaymentConfirmationPhase>('waiting');
  const [confirmedOrder, setConfirmedOrder] = useState<ShopOrder | null>(null);
  const [confirmedAt, setConfirmedAt] = useState<string>('');
  const stripeWaitStartRef = useRef<number>(0);

  const latestUserPaidOrder = useMemo(() => {
    if (!profile) return null;
    const email = profile.email.toLowerCase();
    return (
      [...orders]
        .filter((o) => (o.buyerUid === profile.uid || o.buyerEmail.toLowerCase() === email) && o.paymentStatus === 'paid')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
    );
  }, [orders, profile]);

  useEffect(() => {
    const checkoutState = searchParams.get('checkout');
    if (checkoutState === 'success') {
      clearCart();
      setCartOpen(false);
      stripeWaitStartRef.current = Date.now();
      setConfirmedOrder(null);
      setConfirmedAt('');
      setStripePopupPhase('waiting');
      setStripePopupOpen(true);
      setSearchParams({}, { replace: true });
    } else if (checkoutState === 'cancelled') {
      notify('Pagamento cancelado. Seus itens continuam salvos na sacola.', 'info');
      setSearchParams({}, { replace: true });
    }
  }, [clearCart, notify, searchParams, setCartOpen, setSearchParams]);

  // Pulsa a onda de distorção até o pedido pago chegar via Firestore (ou grace timeout)
  useEffect(() => {
    if (!stripePopupOpen || stripePopupPhase !== 'waiting') return;
    const elapsed = Date.now() - stripeWaitStartRef.current;
    const minPulseMs = 1250;

    if (latestUserPaidOrder) {
      const remaining = Math.max(0, minPulseMs - elapsed);
      const timer = window.setTimeout(() => {
        setConfirmedOrder(latestUserPaidOrder);
        setConfirmedAt(formatConfirmationTime());
        setStripePopupPhase('confirmed');
      }, remaining);
      return () => window.clearTimeout(timer);
    }

    const fallbackTimer = window.setTimeout(() => {
      setConfirmedAt(formatConfirmationTime());
      setStripePopupPhase('confirmed');
    }, 5200);
    return () => window.clearTimeout(fallbackTimer);
  }, [latestUserPaidOrder, stripePopupOpen, stripePopupPhase]);

  const [category, setCategory] = useState('Todos');
  const [rankedHeroIds, setRankedHeroIds] = useState<string[] | null>(null);

  useEffect(() => {
    if (!isFirebaseConfigured) return;
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/shop/hero-ranking`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { productIds?: string[] } | null) => {
        if (!controller.signal.aborted && Array.isArray(data?.productIds) && data.productIds.length > 0) {
          setRankedHeroIds(data.productIds);
        }
      })
      .catch(() => {
        // Silencioso: fallback usa ordenação local
      });
    return () => {
      controller.abort();
    };
  }, []);

  const activeProducts = useMemo(
    () =>
      products
        .filter((p) => p.active)
        .map((p) => {
          const seedMatch = PRODUCTS_SEED.find((s) => s.id === p.id);
          return seedMatch
            ? {
                ...p,
                isolatedImageUrl: p.isolatedImageUrl || seedMatch.isolatedImageUrl,
                images: p.images.length > 0 ? p.images : seedMatch.images,
              }
            : p;
        }),
    [products],
  );

  const handleQuickAdd = (e: React.MouseEvent<HTMLButtonElement>, prod: ShopProduct) => {
    e.preventDefault();
    e.stopPropagation();
    const availableSize = prod.sizes.find((s) => s.stock > 0)?.size ?? prod.sizes[0]?.size;
    if (!availableSize) return;
    const defaultColor = prod.colors?.[0]?.name;
    const cardImg = e.currentTarget.closest('.shop-card-link')?.querySelector('img');
    const originRect = (cardImg ?? e.currentTarget).getBoundingClientRect();
    const ok = addToCart(prod, availableSize, defaultColor);
    if (!ok) return;

    const rawIsolated = resolveProductIsolatedImage(prod);
    if (prod.isolatedImageUrl) {
      launchCartArc({ imageUrl: prod.isolatedImageUrl, originRect });
    } else {
      void getOrCreateIsolatedProductPng(rawIsolated).then((cutoutUrl) => {
        launchCartArc({ imageUrl: cutoutUrl, originRect });
      });
    }
  };

  const categories = useMemo(
    () => ['Todos', ...Array.from(new Set(activeProducts.map((p) => p.category)))],
    [activeProducts],
  );

  const visibleProducts = useMemo(
    () => activeProducts.filter((p) => category === 'Todos' || p.category === category),
    [activeProducts, category],
  );

  const heroMosaicProducts = useMemo(() => {
    if (rankedHeroIds && rankedHeroIds.length > 0) {
      const byId = new Map(activeProducts.map((p) => [p.id, p]));
      const resolved = rankedHeroIds
        .map((id) => byId.get(id))
        .filter((p): p is (typeof activeProducts)[number] => Boolean(p));
      if (resolved.length > 0) return resolved.slice(0, 4);
    }
    return selectHeroMosaicProducts(activeProducts, orders);
  }, [activeProducts, orders, rankedHeroIds]);

  return (
    <section
      className="page-section container m3-reveal"
      style={{ display: 'grid', gap: '2.25rem', paddingBlockEnd: totalItemsCount > 0 ? '5.5rem' : undefined }}
    >
      {/* Destaque principal da Lojinha: título à esquerda + mosaico com 4 produtos à direita */}
      <div className="shop-fivebucks-hero page-hero-card">
        <div className="page-hero-inner">
          <AnimatedClimateTitle scale="split" tone="light" accessibleHeading="Lojinha CAMBLU">
            LOJINHA
          </AnimatedClimateTitle>
          <p className="page-hero-desc">
            Moletons, camisetas, garrafas térmicas e tirantes oficiais da MEDFURB com pagamento via PIX/Cartão e retirada no campus.
          </p>
          <div className="page-hero-actions">
            <button type="button" className="m3-btn m3-btn--gold btn-primary-25d" onClick={() => setCartOpen(true)}>
              <Icon name="shopping_cart" size={19} />
              <span>Sacola ({totalItemsCount})</span>
            </button>
            {!profile?.membershipActive && (
              <Link to="/clube" className="m3-btn m3-btn--outlined" style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.35)' }}>
                <Icon name="workspace_premium" size={18} />
                <span>10% off no Clube</span>
              </Link>
            )}
          </div>
        </div>

        <div className="shop-fivebucks-mosaic" aria-label="Destaques da Lojinha">
          {heroMosaicProducts.map((prod) => (
            <Link
              key={prod.id}
              to={`/lojinha/${getProductSlug(prod)}`}
              className="shop-mosaic-tile"
              aria-label={prod.name}
            >
              <div
                className={prod.isolatedImageUrl ? 'shop-isolated-stage--hero' : undefined}
                style={{
                  aspectRatio: '3 / 4',
                  borderRadius: 'var(--md-sys-shape-corner-md)',
                  overflow: 'hidden',
                  background: prod.isolatedImageUrl
                    ? undefined
                    : prod.images[0]
                      ? 'var(--md-sys-color-surface-container-lowest)'
                      : 'linear-gradient(155deg, #0b241a, #216148)',
                  display: 'grid',
                  placeItems: 'center',
                  padding: prod.isolatedImageUrl || prod.images[0] ? 0 : '0.75rem',
                }}
              >
                {prod.isolatedImageUrl || prod.images[0] ? (
                  <img
                    src={prod.isolatedImageUrl || prod.images[0]}
                    alt={prod.name}
                    className={prod.isolatedImageUrl ? 'shop-isolated-img' : undefined}
                    style={
                      prod.isolatedImageUrl
                        ? undefined
                        : { inlineSize: '100%', blockSize: '100%', objectFit: 'cover' }
                    }
                  />
                ) : (
                  <img
                    src={CAMBLU_CLEAN_CREST_URL}
                    alt={prod.name}
                    style={{ inlineSize: '3.5rem', blockSize: '3.5rem', objectFit: 'contain' }}
                  />
                )}
              </div>
            </Link>
          ))}
        </div>
      </div>

      {/* Destaque Exclusivo: Fardo de Energético (oculto quando desativado no /back) */}
      {energyPackConfig.enabled && (() => {
        const tier473 = energyPackConfig.sizes['473ml'];
        const tier269 = energyPackConfig.sizes['269ml'];
        const disc473 = Math.round(tier473.unitPriceCents * (1 - tier473.discountPercent / 100));
        const disc269 = Math.round(tier269.unitPriceCents * (1 - tier269.discountPercent / 100));
        const bestIs269 = disc269 <= disc473;
        const bestBaseCents = bestIs269 ? tier269.unitPriceCents : tier473.unitPriceCents;
        const bestPackDiscCents = bestIs269 ? disc269 : disc473;
        const bestDiscountPct = bestIs269 ? tier269.discountPercent : tier473.discountPercent;
        const clubPackPreview = calculateShopPrice(
          bestPackDiscCents,
          profile?.membershipTier || 'none',
          Boolean(profile?.membershipActive),
          clubConfig,
          profile,
        );
        const hasClubExtra = clubPackPreview.discountCents > 0;
        const finalDisplayCents = clubPackPreview.totalCents;
        return (
        <Link
          to={`/lojinha/${ENERGY_PACK_ROUTE_SLUG}`}
          className="m3-card m3-card--interactive shop-card-link"
          style={{
            borderRadius: 'var(--md-sys-shape-corner-xl)',
            background: 'var(--md-sys-color-primary-container)',
            color: 'var(--md-sys-color-on-primary-container)',
            border: '1px solid var(--md-sys-color-outline-variant)',
            padding: '1.5rem 1.75rem',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1.25rem',
            textDecoration: 'none',
          }}
        >
          <div style={{ display: 'grid', gap: '0.55rem', maxInlineSize: '42rem' }}>
            <h2 style={{ margin: 0 }}>{energyPackConfig.title}</h2>
            <p className="text-muted" style={{ margin: 0 }}>
              {energyPackConfig.subtitle} A partir de{' '}
              {(bestDiscountPct > 0 || hasClubExtra) && (
                <span style={{ textDecoration: 'line-through', opacity: 0.72, marginInlineEnd: '0.35rem' }}>
                  {formatBrlFromCents(bestBaseCents)}
                </span>
              )}
              <strong style={{ color: '#15803d', fontSize: '1.08em' }}>
                {formatBrlFromCents(finalDisplayCents)}/un
              </strong>
              {bestDiscountPct > 0 && hasClubExtra
                ? ` (${bestDiscountPct}% OFF no fardo + Clube)`
                : bestDiscountPct > 0
                  ? ` (${bestDiscountPct}% OFF no fardo)`
                  : hasClubExtra
                    ? ' (com desconto do Clube)'
                    : ''}
              .
            </p>
            <span
              className="m3-label-small"
              style={{
                color: '#15803d',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                marginBlockStart: '0.15rem',
              }}
            >
              <Icon name="bolt" size={16} />
              <span>Entrega todo dia {energyPackConfig.deliveryDayOfMonth}</span>
            </span>
          </div>
          <span
            className="m3-btn m3-btn--blue btn-primary-25d"
            style={{ pointerEvents: 'none', flexShrink: 0 }}
          >
            <Icon name="add_shopping_cart" size={19} />
            <span>Montar meu fardo</span>
          </span>
        </Link>
        );
      })()}

      {/* Categorias */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }} role="group" aria-label="Filtrar produtos por categoria">
        {categories.map((c) => (
          <button
            key={c}
            type="button"
            className="m3-chip"
            aria-pressed={category === c}
            onClick={() => setCategory(c)}
          >
            {c}
          </button>
        ))}
      </div>

      {/* Vitrine Assimétrica Material You Expressive (cards inteiros clicáveis) */}
      <div style={{ display: 'grid', gap: '1rem' }}>
        <h2>Destaques da Coleção</h2>
        <div className="shop-asymmetric-grid">
          {visibleProducts.map((prod, idx) => {
            const productUrl = `/lojinha/${getProductSlug(prod)}`;
            const clubPreview = calculateShopPrice(
              prod.priceCents,
              profile?.membershipTier || 'none',
              Boolean(profile?.membershipActive),
              clubConfig,
              profile,
            );
            const spanClass =
              idx % 4 === 0
                ? 'shop-asymmetric-item--wide'
                : idx % 4 === 1
                  ? 'shop-asymmetric-item--tall'
                  : 'shop-asymmetric-item--half';

            return (
              <Link
                key={`featured-${prod.id}`}
                to={productUrl}
                className={`m3-card m3-card--interactive shop-card-link ${spanClass}`}
                style={{
                  borderRadius: 'var(--md-sys-shape-corner-xl)',
                  background:
                    idx % 3 === 0
                      ? 'var(--md-sys-color-surface-container-lowest)'
                      : idx % 3 === 1
                        ? 'var(--md-sys-color-primary-container)'
                        : 'var(--camblu-action-blue-container)',
                }}
              >
                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  <div
                    className={prod.isolatedImageUrl ? 'shop-isolated-stage' : undefined}
                    style={{
                      aspectRatio: idx % 4 === 0 ? '16 / 9' : '4 / 3',
                      borderRadius: 'var(--md-sys-shape-corner-lg)',
                      overflow: 'hidden',
                      background: prod.isolatedImageUrl
                        ? undefined
                        : prod.images[0]
                          ? 'var(--md-sys-color-surface-container-lowest)'
                          : 'linear-gradient(145deg, #0f3325, #174936)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    {prod.isolatedImageUrl || prod.images[0] ? (
                      <img
                        src={prod.isolatedImageUrl || prod.images[0]}
                        alt={prod.name}
                        className={prod.isolatedImageUrl ? 'shop-isolated-img' : undefined}
                        style={
                          prod.isolatedImageUrl
                            ? undefined
                            : { inlineSize: '100%', blockSize: '100%', objectFit: 'cover' }
                        }
                        loading="lazy"
                      />
                    ) : (
                      <img
                        src={CAMBLU_CLEAN_CREST_URL}
                        alt={prod.name}
                        style={{ inlineSize: '5.5rem', blockSize: '5.5rem', objectFit: 'contain' }}
                      />
                    )}
                  </div>
                  <span className="m3-label-small">{prod.category}</span>
                  <h3>{prod.name}</h3>
                  <p className="text-muted">{prod.description}</p>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', paddingBlockStart: '0.5rem', borderBlockStart: '1px solid rgb(15 51 37 / 0.14)' }}>
                  <div>
                    {clubPreview.discountCents > 0 && (
                      <span style={{ fontSize: '0.8rem', textDecoration: 'line-through', opacity: 0.72, marginInlineEnd: '0.45rem' }}>
                        {formatBrlFromCents(prod.priceCents)}
                      </span>
                    )}
                    <strong style={{ fontSize: '1.2rem', color: 'var(--md-sys-color-primary)' }}>
                      {formatBrlFromCents(clubPreview.totalCents)}
                    </strong>
                  </div>
                  <button
                    type="button"
                    className="shop-quick-add-btn"
                    aria-label={`Adicionar ${prod.name} à sacola`}
                    disabled={!prod.sizes.some((s) => s.stock > 0)}
                    onClick={(e) => handleQuickAdd(e, prod)}
                  >
                    <Icon name="add_shopping_cart" size={17} />
                    <span>Adicionar</span>
                  </button>
                </div>
              </Link>
            );
          })}
        </div>
      </div>

      {/* Catálogo Convencional Completo (cards inteiros clicáveis, sem botão Ver produto) */}
      <div style={{ display: 'grid', gap: '1rem' }}>
        <h2>Catálogo Completo ({visibleProducts.length})</h2>
        <div className="grid-cards">
          {visibleProducts.map((prod) => {
            const productUrl = `/lojinha/${getProductSlug(prod)}`;
            const totalStock = prod.sizes.reduce((acc, s) => acc + s.stock, 0);
            const clubPreview = calculateShopPrice(
              prod.priceCents,
              profile?.membershipTier || 'none',
              Boolean(profile?.membershipActive),
              clubConfig,
              profile,
            );
            return (
              <Link
                key={prod.id}
                to={productUrl}
                className="m3-card m3-card--interactive shop-card-link"
              >
                <div style={{ display: 'grid', gap: '0.65rem' }}>
                  <div
                    className={prod.isolatedImageUrl ? 'shop-isolated-stage' : undefined}
                    style={{
                      aspectRatio: '4 / 3',
                      borderRadius: 'var(--md-sys-shape-corner-md)',
                      overflow: 'hidden',
                      background: prod.isolatedImageUrl
                        ? undefined
                        : prod.images[0]
                          ? 'var(--md-sys-color-surface-container)'
                          : 'linear-gradient(145deg, #0f3325, #174936)',
                      display: 'grid',
                      placeItems: 'center',
                      color: '#edd16e',
                    }}
                  >
                    {prod.isolatedImageUrl || prod.images[0] ? (
                      <img
                        src={prod.isolatedImageUrl || prod.images[0]}
                        alt={prod.name}
                        className={prod.isolatedImageUrl ? 'shop-isolated-img' : undefined}
                        style={
                          prod.isolatedImageUrl
                            ? undefined
                            : { inlineSize: '100%', blockSize: '100%', objectFit: 'cover' }
                        }
                        loading="lazy"
                      />
                    ) : (
                      <img
                        src={CAMBLU_CLEAN_CREST_URL}
                        alt={prod.name}
                        style={{ inlineSize: '5.5rem', blockSize: '5.5rem', objectFit: 'contain' }}
                      />
                    )}
                  </div>

                  <span
                    className="m3-label-small"
                    style={{ color: totalStock > 0 ? 'var(--md-sys-color-on-surface-variant)' : 'var(--md-sys-color-error)' }}
                  >
                    {prod.category} · {totalStock > 0 ? `${totalStock} disponíveis` : 'Esgotado'}
                  </span>

                  <h3>{prod.name}</h3>
                  <p className="text-muted">{prod.description}</p>
                </div>

                <div
                  style={{
                    paddingBlockStart: '0.75rem',
                    borderBlockStart: '1px solid var(--md-sys-color-outline-variant)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                  }}
                >
                  <div>
                    {clubPreview.discountCents > 0 && (
                      <span
                        style={{
                          fontSize: '0.8rem',
                          textDecoration: 'line-through',
                          color: 'var(--md-sys-color-on-surface-variant)',
                          display: 'block',
                        }}
                      >
                        {formatBrlFromCents(prod.priceCents)}
                      </span>
                    )}
                    <strong style={{ fontSize: '1.15rem', color: 'var(--md-sys-color-primary)' }}>
                      {formatBrlFromCents(clubPreview.totalCents)}
                    </strong>
                  </div>
                  <button
                    type="button"
                    className="shop-quick-add-btn"
                    aria-label={`Adicionar ${prod.name} à sacola`}
                    disabled={totalStock <= 0}
                    onClick={(e) => handleQuickAdd(e, prod)}
                  >
                    <Icon name="add_shopping_cart" size={17} />
                    <span>{totalStock <= 0 ? 'Esgotado' : 'Adicionar'}</span>
                  </button>
                </div>
              </Link>
            );
          })}
        </div>
      </div>

      <FloatingCartPill />

      <PaymentConfirmationDialog
        open={stripePopupOpen}
        phase={stripePopupPhase}
        avatarUrl={profile?.photoURL}
        avatarIcon="shopping_bag"
        preLabel="Confirmando pedido em"
        confirmedPreLabel="Pedido confirmado em"
        subject="Lojinha CAMBLU"
        amountCents={confirmedOrder?.totalCents ?? 0}
        rows={[
          {
            label: 'Pagamento',
            value: confirmedOrder
              ? PAYMENT_METHOD_LABELS[confirmedOrder.paymentMethod] || confirmedOrder.paymentMethod
              : 'Stripe Checkout',
          },
          { label: 'Status', value: 'Aguardando Stripe' },
          {
            label: 'Itens',
            value: confirmedOrder
              ? confirmedOrder.items.length === 1
                ? `${confirmedOrder.items[0].quantity}x ${confirmedOrder.items[0].productName}`
                : `${confirmedOrder.items.reduce((acc, i) => acc + i.quantity, 0)} itens no pedido`
              : 'Lojinha Oficial MEDFURB',
          },
          { label: 'Retirada', value: 'Campus FURB (WhatsApp)' },
        ]}
        confirmedRow={{
          label: 'Confirmado',
          value: confirmedAt || formatConfirmationTime(),
        }}
        statusLabel="Aguardando confirmação do Stripe..."
        doneLabel="Concluir"
        secondaryDoneLabel="Ver meus pedidos"
        onDone={() => setStripePopupOpen(false)}
        onSecondaryDone={() => {
          setStripePopupOpen(false);
          navigate('/meus-pedidos');
        }}
        onClose={() => setStripePopupOpen(false)}
      />
    </section>
  );
}
