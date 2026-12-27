import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FloatingCartPill } from '../components/FloatingCartPill';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { useAppData } from '../context/AppDataContext';
import { useAuth } from '../context/AuthContext';
import { useShopCart } from '../context/ShopCartContext';
import { useToast } from '../components/ToastProvider';
import { calculateShopPrice } from '../lib/clubPricing';
import { ENERGY_PACK_ROUTE_SLUG } from '../lib/energyPack';
import { API_BASE_URL, isFirebaseConfigured } from '../lib/firebase';
import { CAMBLU_CLEAN_CREST_URL, getProductSlug, selectHeroMosaicProducts } from '../lib/shopHelpers';
import { formatBrlFromCents } from '../lib/validators';

/**
 * Lojinha oficial do CAMBLU com destaque principal em mosaico de produtos,
 * vitrine assimétrica Material You Expressive, faixa fotográfica divisória
 * e catálogo completo com cartões clicáveis.
 */
export function ShopPage() {
  const { products, orders, clubConfig, energyPackConfig } = useAppData();
  const { profile } = useAuth();
  const { totalItemsCount, setCartOpen, clearCart } = useShopCart();
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    const checkoutState = searchParams.get('checkout');
    if (checkoutState === 'success') {
      clearCart();
      setCartOpen(false);
      notify('Pagamento confirmado! Confira o seu pedido na seção Meus Pedidos.');
      setSearchParams({}, { replace: true });
    } else if (checkoutState === 'cancelled') {
      notify('Pagamento cancelado. Seus itens continuam salvos na sacola.', 'info');
      setSearchParams({}, { replace: true });
    }
  }, [clearCart, notify, searchParams, setCartOpen, setSearchParams]);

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

  const activeProducts = useMemo(() => products.filter((p) => p.active), [products]);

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
                style={{
                  aspectRatio: '3 / 4',
                  borderRadius: 'var(--md-sys-shape-corner-md)',
                  overflow: 'hidden',
                  background: prod.images[0]
                    ? 'var(--md-sys-color-surface-container-lowest)'
                    : 'linear-gradient(155deg, #0b241a, #216148)',
                  display: 'grid',
                  placeItems: 'center',
                  padding: prod.images[0] ? 0 : '0.75rem',
                }}
              >
                {prod.images[0] ? (
                  <img
                    src={prod.images[0]}
                    alt={prod.name}
                    style={{ inlineSize: '100%', blockSize: '100%', objectFit: 'cover' }}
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
                    style={{
                      aspectRatio: idx % 4 === 0 ? '16 / 9' : '4 / 3',
                      borderRadius: 'var(--md-sys-shape-corner-lg)',
                      overflow: 'hidden',
                      background: prod.images[0]
                        ? 'var(--md-sys-color-surface-container-lowest)'
                        : 'linear-gradient(145deg, #0f3325, #174936)',
                      display: 'grid',
                      placeItems: 'center',
                    }}
                  >
                    {prod.images[0] ? (
                      <img
                        src={prod.images[0]}
                        alt={prod.name}
                        style={{ inlineSize: '100%', blockSize: '100%', objectFit: 'cover' }}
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

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '0.5rem', paddingBlockStart: '0.5rem', borderBlockStart: '1px solid rgb(15 51 37 / 0.14)' }}>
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
                  <Icon name="arrow_forward" size={18} className="m3-badge--blue" />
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
                    style={{
                      aspectRatio: '4 / 3',
                      borderRadius: 'var(--md-sys-shape-corner-md)',
                      overflow: 'hidden',
                      background: prod.images[0]
                        ? 'var(--md-sys-color-surface-container)'
                        : 'linear-gradient(145deg, #0f3325, #174936)',
                      display: 'grid',
                      placeItems: 'center',
                      color: '#edd16e',
                    }}
                  >
                    {prod.images[0] ? (
                      <img
                        src={prod.images[0]}
                        alt={prod.name}
                        style={{ inlineSize: '100%', blockSize: '100%', objectFit: 'cover' }}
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
                  <Icon name="arrow_forward" size={18} className="m3-badge--blue" />
                </div>
              </Link>
            );
          })}
        </div>
      </div>

      <FloatingCartPill />
    </section>
  );
}
