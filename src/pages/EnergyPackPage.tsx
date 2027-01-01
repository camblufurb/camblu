import { useCallback, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FloatingCartPill } from '../components/FloatingCartPill';
import { FullDeliveryIcon } from '../components/FullDeliveryIcon';
import { useCartArc } from '../components/CartArcOverlay';
import { Icon } from '../components/Icon';
import {
  EnergyCrateStage3D,
  type CrateSlotCan,
  type CrushTossCommand,
  type FlyInCommand,
} from '../components/energy/EnergyCrateStage3D';
import { useAppData } from '../context/AppDataContext';
import { useAuth } from '../context/AuthContext';
import { useShopCart } from '../context/ShopCartContext';
import {
  calculateEnergyPackPricing,
  getNextDeliveryDateLabel,
} from '../lib/energyPack';
import { formatBrlFromCents } from '../lib/validators';
import type { EnergyCanSize, EnergyFlavorItem, EnergyPackOrderFlavor } from '../types/domain';

export function EnergyPackPage() {
  const { energyPackConfig } = useAppData();
  const { profile } = useAuth();
  const { addEnergyPackToCart, totalItemsCount, setCartOpen } = useShopCart();
  const { launchCartArc } = useCartArc();

  const [selectedSize, setSelectedSize] = useState<EnergyCanSize>('473ml');
  const [crateCans, setCrateCans] = useState<CrateSlotCan[]>([]);
  const [fastPickup, setFastPickup] = useState(false);
  const [hoveredSlotIndex, setHoveredSlotIndex] = useState<number | null>(null);
  const [flyInQueue, setFlyInQueue] = useState<FlyInCommand[]>([]);
  const [crushQueue, setCrushQueue] = useState<CrushTossCommand[]>([]);

  const slotElementsRef = useRef<Map<number, HTMLElement>>(new Map());
  const flavorVisualRefs = useRef<Map<string, HTMLElement>>(new Map());
  const instanceCounterRef = useRef(0);

  const activeFlavorsAll = useMemo(
    () => energyPackConfig.flavors.filter((f) => f.active),
    [energyPackConfig.flavors],
  );

  const availableFlavors = useMemo(
    () => activeFlavorsAll.filter((f) => f.sizes.includes(selectedSize)),
    [activeFlavorsAll, selectedSize],
  );

  // Ao trocar 473 mL <-> 269 mL, limpa o engradado atual e animações em voo
  const handleSelectSize = (nextSize: EnergyCanSize) => {
    if (nextSize === selectedSize) return;
    setSelectedSize(nextSize);
    setCrateCans([]);
    setFlyInQueue([]);
    setCrushQueue([]);
    setHoveredSlotIndex(null);
  };

  // Colunas e capacidade expansível do engradado: 473mL começa com 6 (3x2), 269mL começa com 12 (4x3)
  const colsPerRow = selectedSize === '473ml' ? 3 : 4;
  const baseSlots = selectedSize === '473ml' ? 6 : 12;
  const maxOccupiedSlot = crateCans.reduce((max, c) => Math.max(max, c.slotIndex), -1);
  const totalSlots = useMemo(() => {
    const needed = Math.max(baseSlots, maxOccupiedSlot + 1);
    // Se todos os espaços visíveis estiverem cheios, expande automaticamente +1 fileira
    const occupiedCount = crateCans.length;
    const target = occupiedCount >= needed ? needed + colsPerRow : needed;
    return Math.ceil(target / colsPerRow) * colsPerRow;
  }, [baseSlots, colsPerRow, crateCans.length, maxOccupiedSlot]);

  const slotMap = useMemo(() => {
    const map = new Map<number, CrateSlotCan>();
    for (const c of crateCans) {
      map.set(c.slotIndex, c);
    }
    return map;
  }, [crateCans]);

  const flavorCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of crateCans) {
      counts.set(c.flavor.id, (counts.get(c.flavor.id) || 0) + 1);
    }
    return counts;
  }, [crateCans]);

  const pricing = useMemo(
    () =>
      calculateEnergyPackPricing(
        energyPackConfig,
        selectedSize,
        crateCans.length,
        fastPickup,
      ),
    [crateCans.length, energyPackConfig, fastPickup, selectedSize],
  );

  const nextDeliveryLabel = useMemo(
    () => getNextDeliveryDateLabel(energyPackConfig.deliveryDayOfMonth),
    [energyPackConfig.deliveryDayOfMonth],
  );

  const handleAddFlavor = (flavor: EnergyFlavorItem) => {
    // Encontra o primeiro espaço circular vazio no engradado
    let targetSlot = 0;
    while (slotMap.has(targetSlot)) {
      targetSlot += 1;
    }

    instanceCounterRef.current += 1;
    const instanceId = `can-${instanceCounterRef.current}-${Date.now()}`;
    const nextCan: CrateSlotCan = {
      instanceId,
      slotIndex: targetSlot,
      flavor,
    };

    const visualEl = flavorVisualRefs.current.get(flavor.id);
    const rect = visualEl?.getBoundingClientRect();

    setCrateCans((prev) => [...prev, nextCan]);

    if (rect) {
      const cmdId = `fly-${instanceId}`;
      setFlyInQueue((prev) => [
        ...prev,
        {
          id: cmdId,
          instanceId,
          slotIndex: targetSlot,
          flavor,
          sourceRect: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
        },
      ]);
    }
  };

  const handleRemoveSlotCan = (can: CrateSlotCan) => {
    setCrateCans((prev) => prev.filter((item) => item.instanceId !== can.instanceId));
    setHoveredSlotIndex(null);
    const cmdId = `crush-${can.instanceId}`;
    setCrushQueue((prev) => [
      ...prev,
      {
        id: cmdId,
        instanceId: can.instanceId,
        slotIndex: can.slotIndex,
        flavor: can.flavor,
      },
    ]);
  };

  const handleFlyInComplete = useCallback((id: string) => {
    setFlyInQueue((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleCrushComplete = useCallback((id: string) => {
    setCrushQueue((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleAddPackToCart = (originEl?: Element | null) => {
    if (crateCans.length === 0) return;
    const grouped = new Map<string, EnergyPackOrderFlavor>();
    for (const c of crateCans) {
      const existing = grouped.get(c.flavor.id);
      if (existing) {
        existing.quantity += 1;
      } else {
        grouped.set(c.flavor.id, {
          flavorId: c.flavor.id,
          flavorName: c.flavor.name,
          quantity: 1,
        });
      }
    }

    const leadCanUrl = crateCans[0]?.flavor.image2dUrl;
    const ok = addEnergyPackToCart(
      {
        size: selectedSize,
        totalCans: crateCans.length,
        flavors: Array.from(grouped.values()),
        unitPriceCents: pricing.unitPriceCents,
        packDiscountPercent: pricing.packDiscountPercent,
        packDiscountCents: pricing.packDiscountCents,
        fastPickup: fastPickup && energyPackConfig.fastPickupEnabled,
        fastPickupDays: energyPackConfig.fastPickupDays,
        fastPickupPriceCents: pricing.fastPickupCents,
        deliveryDayOfMonth: energyPackConfig.deliveryDayOfMonth,
      },
      energyPackConfig,
    );

    if (ok) {
      if (leadCanUrl) {
        launchCartArc({ imageUrl: leadCanUrl, originEl });
        window.setTimeout(() => setCartOpen(true), 620);
      } else {
        setCartOpen(true);
      }
    }
  };

  const setSlotRef = useCallback((slotIndex: number, el: HTMLElement | null) => {
    if (el) {
      slotElementsRef.current.set(slotIndex, el);
    } else {
      slotElementsRef.current.delete(slotIndex);
    }
  }, []);

  if (!energyPackConfig.enabled) {
    return (
      <section className="page-section container energy-page">
        <div
          className="energy-checkout-card"
          style={{ maxInlineSize: '36rem', marginInline: 'auto', textAlign: 'center', justifyItems: 'center' }}
        >
          <span style={{ color: 'var(--md-sys-color-on-surface-variant)', display: 'inline-flex' }}>
            <Icon name="bolt" size={44} />
          </span>
          <h1 style={{ margin: 0 }}>Fardo de Energético indisponível</h1>
          <p className="text-muted" style={{ margin: 0 }}>
            Este sistema especial da Lojinha está temporariamente desativado pela diretoria.
          </p>
          <Link to="/lojinha" className="m3-btn m3-btn--blue">
            <Icon name="arrow_back" size={18} />
            <span>Voltar para a Lojinha</span>
          </Link>
        </div>
      </section>
    );
  }

  const progressRatio = Math.min(100, Math.round((crateCans.length / Math.max(1, pricing.discountThreshold)) * 100));
  const tier473 = energyPackConfig.sizes['473ml'];
  const tier269 = energyPackConfig.sizes['269ml'];

  return (
    <section
      className="page-section container energy-page"
      style={{ paddingBlockEnd: totalItemsCount > 0 ? '6.5rem' : '4rem' }}
    >
      {/* Palco WebGL único sincronizado com os círculos do engradado e animações 2D -> 3D / Amassar */}
      <EnergyCrateStage3D
        size={selectedSize}
        preloadFlavors={activeFlavorsAll}
        seatedCans={crateCans}
        hoveredSlotIndex={hoveredSlotIndex}
        slotElementsRef={slotElementsRef}
        flyInQueue={flyInQueue}
        onFlyInComplete={handleFlyInComplete}
        crushQueue={crushQueue}
        onCrushComplete={handleCrushComplete}
        discountUnlocked={pricing.discountUnlocked}
      />

      {/* Topo de navegação */}
      <div className="energy-topbar">
        <Link to="/lojinha" className="energy-back-link">
          <Icon name="arrow_back" size={18} />
          <span>Voltar para a Lojinha</span>
        </Link>

        <button
          type="button"
          className="m3-btn m3-btn--blue"
          style={{ minBlockSize: '40px' }}
          onClick={() => setCartOpen(true)}
        >
          <Icon name="shopping_cart" size={18} />
          <span>Sacola ({totalItemsCount})</span>
        </button>
      </div>

      {/* Cabeçalho Dark + Seletor deslizante 473 mL / 269 mL */}
      <header className="energy-hero-header">
        <div>
          <span
            className="m3-label-small"
            style={{ color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: '0.35rem', marginBlockEnd: '0.35rem' }}
          >
            <Icon name="bolt" size={16} />
            <span>ENTREGA ATÉ {nextDeliveryLabel.toUpperCase()}</span>
          </span>
          <h1>{energyPackConfig.title}</h1>
          <p>{energyPackConfig.subtitle}</p>
        </div>

        <div
          className="energy-size-tabs"
          data-active={selectedSize}
          role="group"
          aria-label="Selecionar volume da lata"
        >
          <span className="energy-size-tabs__pill" aria-hidden="true" />
          <button
            type="button"
            className="energy-size-tab"
            aria-pressed={selectedSize === '473ml'}
            onClick={() => handleSelectSize('473ml')}
          >
            <span>473 mL</span>
            <small>
              {formatBrlFromCents(tier473.unitPriceCents)}/un · {tier473.discountPercent}% OFF ({tier473.discountThreshold}+)
            </small>
          </button>
          <button
            type="button"
            className="energy-size-tab"
            aria-pressed={selectedSize === '269ml'}
            onClick={() => handleSelectSize('269ml')}
          >
            <span>269 mL</span>
            <small>
              {formatBrlFromCents(tier269.unitPriceCents)}/un · {tier269.discountPercent}% OFF ({tier269.discountThreshold}+)
            </small>
          </button>
        </div>
      </header>

      {/* Builder Principal: Engradado à esquerda / Sabores à direita */}
      <div className="energy-builder-grid">
        {/* ESQUERDA: Engradado de círculos pontilhados + Checkout */}
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div
            className={`energy-crate-panel ${pricing.discountUnlocked ? 'energy-crate-panel--unlocked' : ''}`}
          >
            <div className="energy-crate-header">
              <div className="energy-crate-title">
                <h2>
                  Seu Engradado ({crateCans.length}{' '}
                  {crateCans.length === 1 ? 'lata' : 'latas'})
                </h2>
                <span>
                  {crateCans.length === 0
                    ? 'Clique em "Add" nos sabores ao lado para preencher o engradado'
                    : 'Clique em qualquer latinha no engradado para amassar e remover'}
                </span>
              </div>

              {pricing.discountUnlocked ? (
                <div className="energy-discount-badge" role="status" aria-live="polite">
                  <Icon name="verified" size={17} />
                  <span>{pricing.packDiscountPercent}% OFF ATIVADO</span>
                </div>
              ) : (
                <span
                  style={{
                    fontSize: '0.8rem',
                    fontWeight: 700,
                    color: '#1d4ed8',
                    padding: '0.35rem 0.75rem',
                    borderRadius: '9999px',
                    background: 'rgba(59, 130, 247, 0.12)',
                    border: '1px solid rgba(59, 130, 247, 0.28)',
                  }}
                >
                  Faltam {pricing.remainingForDiscount} para {energyPackConfig.sizes[selectedSize].discountPercent}% OFF
                </span>
              )}
            </div>

            <div className="energy-goal-progress">
              <div className="energy-goal-bar" aria-hidden="true">
                <div className="energy-goal-bar__fill" style={{ width: `${progressRatio}%` }} />
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '0.78rem',
                  color: pricing.discountUnlocked ? '#15803d' : 'var(--md-sys-color-on-surface-variant)',
                  fontWeight: 600,
                }}
              >
                <span>
                  Meta: {pricing.discountThreshold} latinhas de {selectedSize === '473ml' ? '473 mL' : '269 mL'}
                </span>
                {crateCans.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCrateCans([]);
                      setFlyInQueue([]);
                    }}
                    style={{
                      background: 'none',
                      border: 0,
                      color: '#94a3b8',
                      cursor: 'pointer',
                      textDecoration: 'underline',
                      fontSize: '0.78rem',
                      padding: 0,
                    }}
                  >
                    Limpar engradado
                  </button>
                )}
              </div>
            </div>

            {/* Grade circular pontilhada */}
            <div
              className={`energy-crate-grid ${colsPerRow === 3 ? 'energy-crate-grid--cols-3' : 'energy-crate-grid--cols-4'}`}
              role="list"
              aria-label="Espaços do engradado de energéticos"
            >
              {Array.from({ length: totalSlots }).map((_, idx) => {
                const seated = slotMap.get(idx);
                return (
                  <button
                    key={idx}
                    type="button"
                    role="listitem"
                    ref={(el) => setSlotRef(idx, el)}
                    className={`energy-crate-slot ${seated ? 'energy-crate-slot--filled' : ''}`}
                    disabled={!seated}
                    aria-label={
                      seated
                        ? `Remover ${seated.flavor.name} do espaço ${idx + 1}`
                        : `Espaço ${idx + 1} vazio`
                    }
                    onMouseEnter={() => seated && setHoveredSlotIndex(idx)}
                    onMouseLeave={() => setHoveredSlotIndex((prev) => (prev === idx ? null : prev))}
                    onClick={() => seated && handleRemoveSlotCan(seated)}
                  >
                    {!seated && <span className="energy-crate-slot__number">{idx + 1}</span>}
                    {seated && (
                      <span className="energy-crate-slot__hint">{seated.flavor.name.replace(/^Elev\s+/i, '')}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Card de Entrega + Resumo Financeiro + CTA */}
          <div className="energy-checkout-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', color: 'var(--md-sys-color-on-surface)', fontSize: '0.88rem' }}>
              <span style={{ color: '#3b82f7', display: 'inline-flex' }}>
                <Icon name="calendar_month" size={19} />
              </span>
              <span>
                <strong>Entrega padrão gratuita:</strong> até o próximo dia {energyPackConfig.deliveryDayOfMonth} ({nextDeliveryLabel}).
              </span>
            </div>

            {energyPackConfig.fastPickupEnabled && (
              <button
                type="button"
                className="energy-fast-pickup-btn"
                aria-pressed={fastPickup}
                onClick={() => setFastPickup((prev) => !prev)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  <span
                    aria-hidden="true"
                    style={{
                      inlineSize: '20px',
                      blockSize: '20px',
                      borderRadius: '6px',
                      border: fastPickup ? '2px solid #3b82f7' : '2px solid var(--md-sys-color-outline)',
                      background: fastPickup ? '#3b82f7' : 'transparent',
                      color: '#ffffff',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {fastPickup && <Icon name="check" size={14} />}
                  </span>
                  <div style={{ display: 'grid', gap: '0.1rem' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', fontWeight: 700 }}>
                      <FullDeliveryIcon height={13} />
                      <span>Retirar em até {energyPackConfig.fastPickupDays} dias</span>
                    </span>
                    <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                      Taxa fixa por fardo para retirada antecipada no campus
                    </span>
                  </div>
                </div>
                <strong style={{ color: '#008742', whiteSpace: 'nowrap' }}>
                  +{formatBrlFromCents(energyPackConfig.fastPickupPriceCents)}
                </strong>
              </button>
            )}

            <div className="energy-summary-lines">
              <div className="energy-summary-row text-muted">
                <span>
                  {crateCans.length}x {selectedSize === '473ml' ? '473 mL' : '269 mL'} ({formatBrlFromCents(pricing.unitPriceCents)}/un)
                </span>
                <span>{formatBrlFromCents(pricing.grossCents)}</span>
              </div>

              {pricing.discountUnlocked && (
                <div className="energy-summary-row" style={{ color: '#15803d', fontWeight: 700 }}>
                  <span>Desconto do Fardo ({pricing.packDiscountPercent}% OFF)</span>
                  <span>-{formatBrlFromCents(pricing.packDiscountCents)}</span>
                </div>
              )}

              {pricing.fastPickupCents > 0 && (
                <div className="energy-summary-row">
                  <span>Retirada em até {energyPackConfig.fastPickupDays} dias</span>
                  <span>+{formatBrlFromCents(pricing.fastPickupCents)}</span>
                </div>
              )}

              <div
                className="energy-summary-row"
                style={{
                  paddingBlockStart: '0.6rem',
                  marginBlockStart: '0.25rem',
                  borderBlockStart: '1px solid var(--md-sys-color-outline-variant)',
                  fontSize: '1.25rem',
                }}
              >
                <strong>Total do Fardo</strong>
                <strong style={{ color: pricing.discountUnlocked ? '#15803d' : 'var(--md-sys-color-primary)' }}>
                  {formatBrlFromCents(pricing.finalCents)}
                </strong>
              </div>

              {profile?.membershipActive && (
                <span style={{ fontSize: '0.78rem', color: '#2563eb', fontWeight: 600 }}>
                  Seu desconto do Clube CAMBLU acumula automaticamente na sacola.
                </span>
              )}
            </div>

            <button
              type="button"
              className="m3-btn m3-btn--blue btn-primary-25d"
              disabled={crateCans.length === 0}
              style={{ inlineSize: '100%', minBlockSize: '48px', fontSize: '1rem' }}
              onClick={(e) => handleAddPackToCart(e.currentTarget)}
            >
              <Icon name="shopping_bag" size={20} />
              <span>
                {crateCans.length === 0
                  ? 'Adicione latinhas ao engradado'
                  : `Adicionar Fardo à Sacola · ${formatBrlFromCents(pricing.finalCents)}`}
              </span>
            </button>
          </div>
        </div>

        {/* DIREITA: Sabores disponíveis com botão "Add" embaixo */}
        <div className="energy-flavors-panel">
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.75rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.22rem' }}>Sabores Disponíveis</h2>
            <span className="text-muted" style={{ fontSize: '0.84rem' }}>
              {availableFlavors.length} {availableFlavors.length === 1 ? 'sabor' : 'sabores'} em{' '}
              {selectedSize === '473ml' ? '473 mL' : '269 mL'}
            </span>
          </div>

          {availableFlavors.length === 0 ? (
            <div className="energy-checkout-card" style={{ textAlign: 'center', color: '#94a3b8' }}>
              Nenhum sabor cadastrado para {selectedSize === '473ml' ? '473 mL' : '269 mL'} no momento.
            </div>
          ) : (
            <div className="energy-flavors-grid">
              {availableFlavors.map((flavor) => {
                const count = flavorCounts.get(flavor.id) || 0;
                return (
                  <article key={flavor.id} className="energy-flavor-card">
                    <div
                      className="energy-flavor-visual"
                      ref={(el) => {
                        if (el) flavorVisualRefs.current.set(flavor.id, el);
                        else flavorVisualRefs.current.delete(flavor.id);
                      }}
                      style={{
                        border: `1px solid ${flavor.accentHex}44`,
                      }}
                    >
                      {count > 0 && <span className="energy-flavor-count">{count}</span>}

                      {flavor.image2dUrl ? (
                        <img src={flavor.image2dUrl} alt={flavor.name} loading="lazy" />
                      ) : (
                        <div
                          className="energy-flavor-fallback-can"
                          style={{
                            background: `linear-gradient(160deg, #101725 0%, ${flavor.accentHex}bb 52%, #070b12 100%)`,
                          }}
                        >
                          <div style={{ display: 'grid', gap: '0.2rem' }}>
                            <span style={{ color: '#ffffff', display: 'inline-flex', marginInline: 'auto' }}>
                              <Icon name="bolt" size={26} />
                            </span>
                            <strong style={{ color: '#ffffff', fontSize: '0.78rem', letterSpacing: '0.03em' }}>
                              {flavor.name}
                            </strong>
                            <span style={{ color: 'rgba(255,255,255,0.8)', fontSize: '0.68rem', fontWeight: 700 }}>
                              {selectedSize === '473ml' ? '473 mL' : '269 mL'}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="energy-flavor-meta">
                      <div>
                        <strong>{flavor.name}</strong>
                        {flavor.subtitle && <small style={{ display: 'block' }}>{flavor.subtitle}</small>}
                      </div>

                      <button
                        type="button"
                        className="energy-add-btn"
                        onClick={() => handleAddFlavor(flavor)}
                      >
                        <Icon name="add" size={18} />
                        <span>Add</span>
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <FloatingCartPill />
    </section>
  );
}
