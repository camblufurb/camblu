import { useShopCart } from '../context/ShopCartContext';
import { formatBrlFromCents } from '../lib/validators';
import { resolveProductIsolatedImage } from './CartArcOverlay';
import { Icon } from './Icon';

export function FloatingCartPill() {
  const { cart, totalItemsCount, totalCents, setCartOpen } = useShopCart();
  const visibleEntries = cart.slice(0, 2);
  const extraCount = Math.max(0, totalItemsCount - visibleEntries.reduce((acc, item) => acc + item.quantity, 0));

  return (
    <div className="m3-floating-bag-wrap" data-visible={totalItemsCount > 0 ? 'true' : 'false'}>
      <button
        type="button"
        className="m3-floating-bag"
        data-cart-target="floating"
        aria-label={`Abrir sacola com ${totalItemsCount} itens, total ${formatBrlFromCents(totalCents)}`}
        tabIndex={totalItemsCount > 0 ? 0 : -1}
        onClick={() => setCartOpen(true)}
      >
        <span className="m3-floating-bag__icon">
          <Icon name="shopping_cart" size={20} />
        </span>

        <span className="m3-floating-bag__thumbs" aria-hidden="true">
          {visibleEntries.map((entry) => {
            const thumbSrc = resolveProductIsolatedImage(entry.product);
            const isIsolated = Boolean(entry.product.isolatedImageUrl);
            return (
              <img
                key={`${entry.product.id}-${entry.size}-${entry.colorName || ''}`}
                src={thumbSrc}
                alt=""
                className="m3-floating-bag__thumb"
                style={
                  isIsolated
                    ? { objectFit: 'contain', padding: '2px', background: '#f2f6f3' }
                    : undefined
                }
              />
            );
          })}
          {extraCount > 0 && <span className="m3-floating-bag__more">+{extraCount}</span>}
        </span>

        <span className="m3-floating-bag__meta">
          <strong>{totalItemsCount === 1 ? '1 item' : `${totalItemsCount} itens`}</strong>
          <span>{formatBrlFromCents(totalCents)}</span>
        </span>
      </button>
    </div>
  );
}
