import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getCartEntryUnitPriceCents, useShopCart } from '../context/ShopCartContext';
import { formatBrlFromCents } from '../lib/validators';
import { FullDeliveryIcon } from './FullDeliveryIcon';
import { Icon } from './Icon';
import { M3Dialog } from './M3Dialog';
import {
  formatConfirmationTime,
  PaymentConfirmationDialog,
  type PaymentConfirmationPhase,
  type PaymentSummaryRow,
} from './PaymentConfirmationDialog';
import { useToast } from './ToastProvider';

interface OrderPopupSnapshot {
  totalCents: number;
  rows: PaymentSummaryRow[];
  confirmedAt?: string;
}

export function ShopCartDialog() {
  const {
    cart,
    cartOpen,
    setCartOpen,
    paymentMethod,
    setPaymentMethod,
    submitting,
    subtotalCents,
    discountCents,
    discountPercent,
    totalCents,
    updateQuantity,
    removeFromCart,
    checkout,
  } = useShopCart();
  const { profile, signInWithGoogle, isDemoMode } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();

  const [popupOpen, setPopupOpen] = useState(false);
  const [popupPhase, setPopupPhase] = useState<PaymentConfirmationPhase>('confirm');
  const [popupSnapshot, setPopupSnapshot] = useState<OrderPopupSnapshot | null>(null);
  const [popupError, setPopupError] = useState<string | null>(null);

  const handleOpenConfirmPopup = async () => {
    if (cart.length === 0) return;
    if (!profile) {
      await signInWithGoogle(isDemoMode ? 'student' : undefined);
      return;
    }
    if (!profile.profileCompleted) {
      notify('Complete seu WhatsApp e CPF no Perfil antes de finalizar a compra.', 'info');
      setCartOpen(false);
      navigate('/perfil');
      return;
    }

    const totalItems = cart.reduce((acc, item) => acc + item.quantity, 0);
    const itemsSummary =
      cart.length === 1
        ? `${cart[0].quantity}x ${cart[0].product.name}`
        : `${totalItems} itens (${cart[0].product.name} + ${cart.length - 1})`;

    const rows: PaymentSummaryRow[] = [
      { label: 'Pagamento', value: paymentMethod === 'stripe_pix' ? 'PIX (Stripe)' : 'Cartão / Carteira Digital' },
      { label: 'Status', value: 'Pronto para confirmar' },
      { label: 'Itens', value: itemsSummary },
      discountCents > 0
        ? { label: `Clube (${discountPercent}%)`, value: `-${formatBrlFromCents(discountCents)}` }
        : { label: 'Subtotal', value: formatBrlFromCents(subtotalCents) },
    ];

    setPopupSnapshot({ totalCents, rows });
    setPopupError(null);
    setPopupPhase('confirm');
    setCartOpen(false);
    setPopupOpen(true);
  };

  const handleConfirmOrder = async () => {
    setPopupError(null);
    setPopupPhase('waiting');
    await checkout(() => navigate('/perfil'), {
      demoDelayMs: 1450,
      silentToast: true,
      onConfirmed: () => {
        setPopupSnapshot((prev) => (prev ? { ...prev, confirmedAt: formatConfirmationTime() } : prev));
        setPopupPhase('confirmed');
      },
      onError: (msg) => {
        setPopupError(msg);
        setPopupPhase('error');
      },
    });
  };

  const handleClosePopup = () => {
    setPopupOpen(false);
    setPopupError(null);
    if (popupPhase === 'confirm' || popupPhase === 'error') {
      setPopupPhase('confirm');
    }
  };

  return (
    <>
      <M3Dialog open={cartOpen} onClose={() => setCartOpen(false)} title="Minha Sacola — Lojinha CAMBLU">
        {cart.length === 0 ? (
          <p className="text-muted">Sua sacola está vazia.</p>
        ) : (
          <div style={{ display: 'grid', gap: '1rem' }}>
            {cart.map((item) => {
              const unitPriceCents = getCartEntryUnitPriceCents(item);
              const hasExtra = Boolean(item.extraOptionSelected && item.product.extraOption?.enabled);
              return (
                <div
                  key={`${item.product.id}-${item.size}-${item.colorName || ''}-${hasExtra ? 'extra' : 'base'}`}
                  className="m3-card m3-card--tonal"
                  style={{
                    padding: '0.85rem 1rem',
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.75rem',
                  }}
                >
                  <div>
                    <strong>{item.product.name}</strong>
                    <span className="m3-body-medium" style={{ display: 'block', fontSize: '0.84rem' }}>
                      {item.energyPackMeta ? `Fardo: ${item.size}` : `Tamanho: ${item.size}`}
                      {item.colorName ? ` · ${item.energyPackMeta ? 'Sabores' : 'Cor'}: ${item.colorName}` : ''}
                    </span>
                    {item.energyPackMeta && item.energyPackMeta.packDiscountPercent > 0 && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.3rem',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          color: '#008742',
                          marginTop: '0.2rem',
                        }}
                      >
                        <Icon name="local_offer" size={14} />
                        <span>
                          {item.energyPackMeta.packDiscountPercent}% OFF no fardo aplicado (-
                          {formatBrlFromCents(item.energyPackMeta.packDiscountCents)})
                        </span>
                      </span>
                    )}
                    {item.energyPackMeta && !item.energyPackMeta.fastPickup && (
                      <span className="text-muted" style={{ display: 'block', fontSize: '0.78rem', marginTop: '0.15rem' }}>
                        Entrega até o próximo dia {item.energyPackMeta.deliveryDayOfMonth}
                      </span>
                    )}
                    {hasExtra && item.product.extraOption && (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          color: item.product.extraOption.type === 'fast_delivery' ? '#008742' : 'var(--camblu-action-blue)',
                          marginTop: '0.2rem',
                        }}
                      >
                        {item.product.extraOption.type === 'fast_delivery' && <FullDeliveryIcon height={11} />}
                        <span>
                          + {item.product.extraOption.type === 'fast_delivery' ? 'Entrega rápida' : item.product.extraOption.label}{' '}
                          ({item.product.extraOption.deliveryDays} {item.product.extraOption.deliveryDays === 1 ? 'dia' : 'dias'}) ·{' '}
                          {formatBrlFromCents(item.product.extraOption.priceCents)}
                        </span>
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      aria-label={`Diminuir quantidade de ${item.product.name}`}
                      style={{ minInlineSize: '34px', minBlockSize: '34px', padding: '0.25rem' }}
                      onClick={() => updateQuantity(item.product.id, item.size, item.colorName, -1, item.extraOptionSelected)}
                    >
                      <Icon name="remove" size={16} />
                    </button>
                    <strong style={{ minInlineSize: '1.5rem', textAlign: 'center' }}>{item.quantity}</strong>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      aria-label={`Aumentar quantidade de ${item.product.name}`}
                      style={{ minInlineSize: '34px', minBlockSize: '34px', padding: '0.25rem' }}
                      onClick={() => updateQuantity(item.product.id, item.size, item.colorName, 1, item.extraOptionSelected)}
                    >
                      <Icon name="add" size={16} />
                    </button>

                    <strong style={{ marginInlineStart: '0.35rem' }}>
                      {formatBrlFromCents(unitPriceCents * item.quantity)}
                    </strong>

                    <button
                      type="button"
                      className="m3-icon-btn"
                      aria-label="Remover item"
                      onClick={() => removeFromCart(item.product.id, item.size, item.colorName, item.extraOptionSelected)}
                    >
                      <Icon name="delete" size={18} />
                    </button>
                  </div>
                </div>
              );
            })}

            <div className="m3-card m3-card--gold" style={{ display: 'grid', gap: '0.35rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Subtotal</span>
                <span>{formatBrlFromCents(subtotalCents)}</span>
              </div>
              {discountCents > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--md-sys-color-success)' }}>
                  <span>Desconto Clube CAMBLU ({discountPercent}%)</span>
                  <strong>-{formatBrlFromCents(discountCents)}</strong>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.15rem' }}>
                <strong>Total</strong>
                <strong>{formatBrlFromCents(totalCents)}</strong>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m3-chip"
                aria-pressed={paymentMethod === 'stripe_pix'}
                onClick={() => setPaymentMethod('stripe_pix')}
              >
                <Icon name="qr_code" size={17} />
                <span>PIX</span>
              </button>
              <button
                type="button"
                className="m3-chip"
                aria-pressed={paymentMethod === 'stripe_card'}
                onClick={() => setPaymentMethod('stripe_card')}
              >
                <Icon name="credit_card" size={17} />
                <span>Cartão / Apple & Google Pay</span>
              </button>
            </div>

            <button
              type="button"
              className="m3-btn m3-btn--blue"
              disabled={submitting}
              onClick={() => void handleOpenConfirmPopup()}
            >
              <Icon name="lock" size={18} />
              <span>{submitting ? 'Abrindo pagamento...' : 'Finalizar Pedido'}</span>
            </button>
          </div>
        )}
      </M3Dialog>

      {popupSnapshot && (
        <PaymentConfirmationDialog
          open={popupOpen}
          phase={popupPhase}
          avatarUrl={profile?.photoURL}
          avatarIcon="shopping_bag"
          preLabel="Finalizando pedido em"
          confirmedPreLabel="Pedido confirmado em"
          subject="Lojinha CAMBLU"
          amountCents={popupSnapshot.totalCents}
          rows={popupSnapshot.rows}
          confirmedRow={{
            label: 'Confirmado',
            value: popupSnapshot.confirmedAt || formatConfirmationTime(),
          }}
          statusLabel={
            isDemoMode
              ? 'Aguardando confirmação do Stripe...'
              : 'Conectando ao checkout seguro do Stripe...'
          }
          confirmLabel="Confirmar pedido"
          doneLabel="Concluir"
          secondaryDoneLabel="Ver meus pedidos"
          errorMessage={popupError}
          onConfirm={() => void handleConfirmOrder()}
          onDone={handleClosePopup}
          onSecondaryDone={() => {
            setPopupOpen(false);
            navigate('/meus-pedidos');
          }}
          onClose={handleClosePopup}
        />
      )}
    </>
  );
}
