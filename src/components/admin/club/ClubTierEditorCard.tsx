import { useEffect, useState, type CSSProperties } from 'react';
import { Icon } from '../../Icon';
import { M3Dialog } from '../../M3Dialog';
import { M3Switch } from '../../M3Switch';
import { CLUB_MAX_PRICE_CENTS, CLUB_MIN_PRICE_CENTS, CLUB_PLANS } from '../../../lib/clubPricing';
import { formatBrlFromCents } from '../../../lib/validators';
import type { ClubPerkEntry, ClubPlanConfigEntry, MembershipCycle } from '../../../types/domain';

const CURATED_PERK_ICONS: ReadonlyArray<{ name: string; label: string }> = [
  { name: 'badge', label: 'Carteirinha' },
  { name: 'shopping_bag', label: 'Lojinha' },
  { name: 'confirmation_number', label: 'Ingresso' },
  { name: 'science', label: 'SECIMED / Ciência' },
  { name: 'local_cafe', label: 'Coffee Break' },
  { name: 'restaurant', label: 'Alimentação' },
  { name: 'celebration', label: 'Eventos' },
  { name: 'checkroom', label: 'Camiseta / Vestuário' },
  { name: 'auto_stories', label: 'Estudos / Parcerias' },
  { name: 'workspace_premium', label: 'Premium' },
  { name: 'verified', label: 'Verificado' },
  { name: 'bolt', label: 'Destaque Rápido' },
  { name: 'diamond', label: 'Exclusivo' },
  { name: 'percent', label: 'Desconto' },
  { name: 'loyalty', label: 'Fidelidade' },
  { name: 'school', label: 'Acadêmico' },
  { name: 'medical_services', label: 'Medicina' },
  { name: 'groups', label: 'Comunidade' },
  { name: 'star', label: 'Prioridade' },
  { name: 'redeem', label: 'Brinde' },
  { name: 'check_circle', label: 'Incluído' },
];

function centsToInputStr(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',');
}

function parseBrlInputToCents(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.,]/g, '').replace(/\./g, ',');
  if (!cleaned) return null;
  const parts = cleaned.split(',');
  if (parts.length > 2) return null;
  const normalized = parts.length === 2 ? `${parts[0] || '0'}.${parts[1].slice(0, 2)}` : parts[0];
  const parsed = Number.parseFloat(normalized);
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

interface ClubTierEditorCardProps {
  plan: ClubPlanConfigEntry;
  inheritedPerks?: ClubPerkEntry[];
  onChange: (nextPlan: ClubPlanConfigEntry) => void;
}

export function ClubTierEditorCard({ plan, inheritedPerks = [], onChange }: ClubTierEditorCardProps) {
  const visualMeta = CLUB_PLANS.find((base) => base.tier === plan.tier) || CLUB_PLANS[0];
  const [monthlyInput, setMonthlyInput] = useState(() => centsToInputStr(plan.monthlyCents));
  const [semesterInput, setSemesterInput] = useState(() => centsToInputStr(plan.semesterCents));
  const [previewCycle, setPreviewCycle] = useState<MembershipCycle>('mensal');
  const [iconPickerPerkIdx, setIconPickerPerkIdx] = useState<number | null>(null);

  // Sincroniza inputs de moeda ao trocar de plano ou restaurar padrões
  useEffect(() => {
    setMonthlyInput(centsToInputStr(plan.monthlyCents));
    setSemesterInput(centsToInputStr(plan.semesterCents));
  }, [plan.tier, plan.monthlyCents, plan.semesterCents]);

  const handlePriceInputChange = (field: 'monthlyCents' | 'semesterCents', raw: string) => {
    if (field === 'monthlyCents') setMonthlyInput(raw);
    else setSemesterInput(raw);

    const parsed = parseBrlInputToCents(raw);
    if (parsed !== null && parsed >= CLUB_MIN_PRICE_CENTS && parsed <= CLUB_MAX_PRICE_CENTS) {
      onChange({ ...plan, [field]: parsed });
    }
  };

  const handlePriceInputBlur = (field: 'monthlyCents' | 'semesterCents') => {
    const raw = field === 'monthlyCents' ? monthlyInput : semesterInput;
    const parsed = parseBrlInputToCents(raw);
    const safeCents =
      parsed === null
        ? plan[field]
        : Math.max(CLUB_MIN_PRICE_CENTS, Math.min(CLUB_MAX_PRICE_CENTS, parsed));
    onChange({ ...plan, [field]: safeCents });
    if (field === 'monthlyCents') setMonthlyInput(centsToInputStr(safeCents));
    else setSemesterInput(centsToInputStr(safeCents));
  };

  const updateBenefitPercent = (
    key: keyof ClubPlanConfigEntry['benefitsConfig'],
    value: number,
  ) => {
    const clamped = Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 0)));
    onChange({
      ...plan,
      benefitsConfig: {
        ...plan.benefitsConfig,
        [key]: clamped,
      },
    });
  };

  const updatePerk = (index: number, patch: Partial<ClubPerkEntry>) => {
    const nextPerks = plan.perks.map((item, i) => (i === index ? { ...item, ...patch } : item));
    onChange({ ...plan, perks: nextPerks });
  };

  const movePerk = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= plan.perks.length) return;
    const nextPerks = [...plan.perks];
    const [moved] = nextPerks.splice(index, 1);
    nextPerks.splice(target, 0, moved);
    onChange({ ...plan, perks: nextPerks });
  };

  const removePerk = (index: number) => {
    if (plan.perks.length <= 1) return;
    onChange({ ...plan, perks: plan.perks.filter((_, i) => i !== index) });
  };

  const addPerk = () => {
    if (plan.perks.length >= 20) return;
    onChange({
      ...plan,
      perks: [{ text: '', icon: 'check_circle', isNewAtTier: false, cascadeToHigherTiers: false }, ...plan.perks],
    });
  };

  const monthlyEquivalentCents = Math.round(plan.semesterCents / 6);
  const sixMonthsAtMonthlyCents = plan.monthlyCents * 6;
  const semesterSavingsPercent =
    sixMonthsAtMonthlyCents > 0
      ? Math.round(((sixMonthsAtMonthlyCents - plan.semesterCents) / sixMonthsAtMonthlyCents) * 100)
      : 0;

  const previewPriceCents = previewCycle === 'mensal' ? plan.monthlyCents : plan.semesterCents;
  const previewPerks = [
    ...plan.perks.filter((p) => p.text.trim()),
    ...inheritedPerks,
  ];

  return (
    <div className="club-admin-editor-grid m3-motion-panel">
      <div style={{ display: 'grid', gap: '1.25rem' }}>
        {/* Bloco 1: Valores da assinatura */}
        <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
          <div>
            <h2 style={{ fontSize: '1.15rem' }}>Valores do plano {plan.name}</h2>
            <p className="text-muted" style={{ fontSize: '0.88rem' }}>
              Valores aplicados em novas assinaturas e reativações via Stripe (mínimo R$ 0,50).
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.9rem' }}>
            <label style={{ display: 'grid', gap: '0.35rem' }}>
              <span style={{ fontWeight: 620 }}>Mensal (R$ / mês)</span>
              <input
                type="text"
                inputMode="decimal"
                className="m3-input"
                aria-label={`Valor mensal do plano ${plan.name} em reais`}
                value={monthlyInput}
                onChange={(e) => handlePriceInputChange('monthlyCents', e.target.value)}
                onBlur={() => handlePriceInputBlur('monthlyCents')}
              />
              <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                Cobrança recorrente mensal no cartão via Stripe.
              </span>
            </label>

            <label style={{ display: 'grid', gap: '0.35rem' }}>
              <span style={{ fontWeight: 620 }}>Semestral (R$ / 6 meses)</span>
              <input
                type="text"
                inputMode="decimal"
                className="m3-input"
                aria-label={`Valor semestral do plano ${plan.name} em reais`}
                value={semesterInput}
                onChange={(e) => handlePriceInputChange('semesterCents', e.target.value)}
                onBlur={() => handlePriceInputBlur('semesterCents')}
              />
              <span className="text-muted" style={{ fontSize: '0.78rem' }}>
                Equivale a <strong>{formatBrlFromCents(monthlyEquivalentCents)}/mês</strong>
                {semesterSavingsPercent > 0 ? ` (${semesterSavingsPercent}% de economia no semestral)` : ''}
              </span>
            </label>
          </div>

          {inheritedPerks.length > 0 && (
            <p className="text-muted" style={{ fontSize: '0.82rem', margin: 0 }}>
              + {inheritedPerks.length} benefício{inheritedPerks.length === 1 ? '' : 's'} herdado{inheritedPerks.length === 1 ? '' : 's'} de planos anteriores via &ldquo;Próximos&rdquo; (exibido{inheritedPerks.length === 1 ? '' : 's'} sem destaque na prévia e em /clube).
            </p>
          )}
        </article>

        {/* Bloco 2: Regras automáticas de desconto no checkout */}
        <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
          <div>
            <h2 style={{ fontSize: '1.15rem' }}>Regras automáticas de desconto</h2>
            <p className="text-muted" style={{ fontSize: '0.88rem' }}>
              Aplicadas automaticamente na Lojinha, nos eventos e no servidor Stripe para assinantes ativos deste nível.
            </p>
          </div>

          <div className="club-admin-discount-grid">
            <div className="club-admin-discount-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <strong style={{ fontSize: '0.92rem' }}>Lojinha Oficial</strong>
                <span className="m3-badge m3-badge--blue">{plan.benefitsConfig.shopDiscountPercent}% off</span>
              </div>
              <input
                type="number"
                min={0}
                max={95}
                className="m3-input"
                aria-label={`Percentual de desconto na Lojinha para ${plan.name}`}
                value={plan.benefitsConfig.shopDiscountPercent}
                onChange={(e) =>
                  updateBenefitPercent(
                    'shopDiscountPercent',
                    Math.min(95, Number.parseInt(e.target.value || '0', 10)),
                  )
                }
              />
              <div className="club-admin-preset-row">
                {[0, 10, 15, 20].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    className="club-admin-preset-btn"
                    aria-pressed={plan.benefitsConfig.shopDiscountPercent === pct}
                    onClick={() => updateBenefitPercent('shopDiscountPercent', pct)}
                  >
                    {pct === 0 ? 'Sem desc.' : `${pct}%`}
                  </button>
                ))}
              </div>
            </div>

            <div className="club-admin-discount-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <strong style={{ fontSize: '0.92rem' }}>Eventos CAMBLU</strong>
                <span className={`m3-badge ${plan.benefitsConfig.regularEventDiscountPercent === 100 ? 'm3-badge--success' : 'm3-badge--blue'}`}>
                  {plan.benefitsConfig.regularEventDiscountPercent === 100
                    ? 'Gratuito'
                    : `${plan.benefitsConfig.regularEventDiscountPercent}% off`}
                </span>
              </div>
              <input
                type="number"
                min={0}
                max={100}
                className="m3-input"
                aria-label={`Percentual de desconto em eventos regulares para ${plan.name}`}
                value={plan.benefitsConfig.regularEventDiscountPercent}
                onChange={(e) =>
                  updateBenefitPercent('regularEventDiscountPercent', Number.parseInt(e.target.value || '0', 10))
                }
              />
              <div className="club-admin-preset-row">
                {[0, 10, 50, 100].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    className="club-admin-preset-btn"
                    aria-pressed={plan.benefitsConfig.regularEventDiscountPercent === pct}
                    onClick={() => updateBenefitPercent('regularEventDiscountPercent', pct)}
                  >
                    {pct === 0 ? '0%' : pct === 100 ? 'Grátis (100%)' : `${pct}%`}
                  </button>
                ))}
              </div>
            </div>

            <div className="club-admin-discount-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                <strong style={{ fontSize: '0.92rem' }}>SECIMED</strong>
                <span className={`m3-badge ${plan.benefitsConfig.secimedDiscountPercent === 100 ? 'm3-badge--success' : 'm3-badge--blue'}`}>
                  {plan.benefitsConfig.secimedDiscountPercent === 100
                    ? 'Gratuito'
                    : `${plan.benefitsConfig.secimedDiscountPercent}% off`}
                </span>
              </div>
              <input
                type="number"
                min={0}
                max={100}
                className="m3-input"
                aria-label={`Percentual de desconto na SECIMED para ${plan.name}`}
                value={plan.benefitsConfig.secimedDiscountPercent}
                onChange={(e) =>
                  updateBenefitPercent('secimedDiscountPercent', Number.parseInt(e.target.value || '0', 10))
                }
              />
              <div className="club-admin-preset-row">
                {[0, 10, 50, 100].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    className="club-admin-preset-btn"
                    aria-pressed={plan.benefitsConfig.secimedDiscountPercent === pct}
                    onClick={() => updateBenefitPercent('secimedDiscountPercent', pct)}
                  >
                    {pct === 0 ? '0%' : pct === 100 ? 'Grátis (100%)' : `${pct}%`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {inheritedPerks.length > 0 && (
            <p className="text-muted" style={{ fontSize: '0.82rem', margin: 0 }}>
              + {inheritedPerks.length} benefício{inheritedPerks.length === 1 ? '' : 's'} herdado{inheritedPerks.length === 1 ? '' : 's'} de planos anteriores via &ldquo;Próximos&rdquo; (exibido{inheritedPerks.length === 1 ? '' : 's'} sem destaque na prévia e em /clube).
            </p>
          )}
        </article>

        {/* Bloco 3: Identidade textual do card */}
        <article className="m3-card" style={{ display: 'grid', gap: '0.9rem' }}>
          <div>
            <h2 style={{ fontSize: '1.15rem' }}>Apresentação do cartão em /clube</h2>
            <p className="text-muted" style={{ fontSize: '0.88rem' }}>
              Personalize o nome exibido, subtítulo de nível e descrição resumida do plano.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.85rem' }}>
            <label style={{ display: 'grid', gap: '0.35rem' }}>
              <span>Nome do plano</span>
              <input
                type="text"
                maxLength={60}
                className="m3-input"
                value={plan.name}
                onChange={(e) => onChange({ ...plan, name: e.target.value })}
              />
            </label>

            <label style={{ display: 'grid', gap: '0.35rem' }}>
              <span>Rótulo de nível</span>
              <input
                type="text"
                maxLength={80}
                className="m3-input"
                placeholder="Ex.: Nível 2 · Mais Escolhido"
                value={plan.levelLabel}
                onChange={(e) => onChange({ ...plan, levelLabel: e.target.value })}
              />
            </label>
          </div>

          <label style={{ display: 'grid', gap: '0.35rem' }}>
            <span>Descrição curta</span>
            <textarea
              rows={2}
              maxLength={260}
              className="m3-input"
              value={plan.tagline}
              onChange={(e) => onChange({ ...plan, tagline: e.target.value })}
            />
          </label>
        </article>

        {/* Bloco 4: Lista de benefícios do card */}
        <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.65rem' }}>
            <div>
              <h2 style={{ fontSize: '1.15rem' }}>Benefícios listados no cartão ({plan.perks.length}/20)</h2>
              <p className="text-muted" style={{ fontSize: '0.88rem' }}>
                Ative &ldquo;Destaque&rdquo; para ressaltar novidades exclusivas deste nível com o ícone escolhido.
              </p>
            </div>
            <button
              type="button"
              className="m3-btn m3-btn--tonal"
              style={{ minBlockSize: '38px' }}
              disabled={plan.perks.length >= 20}
              onClick={addPerk}
            >
              <Icon name="add" size={18} />
              <span>Adicionar benefício</span>
            </button>
          </div>

          <div className="club-admin-perk-list">
            {plan.perks.map((perk, idx) => (
              <div key={`${plan.tier}-perk-${idx}`} className="club-admin-perk-row">
                <div className="club-admin-perk-main">
                  <button
                    type="button"
                    className="m3-icon-btn"
                    aria-label={`Escolher ícone do benefício ${idx + 1}`}
                    title="Alterar ícone"
                    onClick={() => setIconPickerPerkIdx(idx)}
                  >
                    <Icon name={perk.icon || 'check_circle'} filled={Boolean(perk.isNewAtTier)} size={20} />
                  </button>

                  <input
                    type="text"
                    maxLength={220}
                    className="m3-input"
                    style={{ flex: '1 1 16rem' }}
                    placeholder="Descreva o benefício..."
                    aria-label={`Texto do benefício ${idx + 1} do plano ${plan.name}`}
                    value={perk.text}
                    onChange={(e) => updatePerk(idx, { text: e.target.value })}
                  />
                </div>

                <div className="club-admin-perk-controls">
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.55rem' }}>
                    <M3Switch
                      checked={Boolean(perk.isNewAtTier)}
                      ariaLabel={`Destacar benefício ${idx + 1} como novidade do nível`}
                      onChange={(checked) => updatePerk(idx, { isNewAtTier: checked })}
                    />
                    <span style={{ fontSize: '0.84rem', fontWeight: 560 }}>Destaque do nível</span>
                  </div>

                  {plan.tier !== 'lendario' && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.55rem' }}>
                      <M3Switch
                        checked={Boolean(perk.cascadeToHigherTiers)}
                        ariaLabel={`Repetir benefício ${idx + 1} nos planos mais caros`}
                        onChange={(checked) => updatePerk(idx, { cascadeToHigherTiers: checked })}
                      />
                      <span style={{ fontSize: '0.84rem', fontWeight: 560 }}>Próximos</span>
                    </div>
                  )}

                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      aria-label="Mover benefício para cima"
                      disabled={idx === 0}
                      onClick={() => movePerk(idx, -1)}
                    >
                      <Icon name="arrow_upward" size={18} />
                    </button>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      aria-label="Mover benefício para baixo"
                      disabled={idx === plan.perks.length - 1}
                      onClick={() => movePerk(idx, 1)}
                    >
                      <Icon name="arrow_downward" size={18} />
                    </button>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      aria-label="Remover benefício"
                      disabled={plan.perks.length <= 1}
                      onClick={() => removePerk(idx)}
                    >
                      <Icon name="delete" size={18} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {inheritedPerks.length > 0 && (
            <p className="text-muted" style={{ fontSize: '0.82rem', margin: 0 }}>
              + {inheritedPerks.length} benefício{inheritedPerks.length === 1 ? '' : 's'} herdado{inheritedPerks.length === 1 ? '' : 's'} de planos anteriores via &ldquo;Próximos&rdquo; (exibido{inheritedPerks.length === 1 ? '' : 's'} sem destaque na prévia e em /clube).
            </p>
          )}
        </article>
      </div>

      {/* Coluna lateral: Prévia ao vivo do cartão como aparece em /clube */}
      <aside className="club-admin-preview-sticky" aria-label="Prévia ao vivo do cartão do plano">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
          <strong style={{ fontSize: '0.92rem' }}>Prévia em /clube</strong>
          <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
            <button
              type="button"
              className="club-admin-preset-btn"
              aria-pressed={previewCycle === 'mensal'}
              onClick={() => setPreviewCycle('mensal')}
            >
              Mensal
            </button>
            <button
              type="button"
              className="club-admin-preset-btn"
              aria-pressed={previewCycle === 'semestral'}
              onClick={() => setPreviewCycle('semestral')}
            >
              Semestral
            </button>
          </div>
        </div>

        <article
          className="club-tier-card"
          style={
            {
              '--tier-color': visualMeta.themeColor,
              '--tier-ink': plan.tier === 'lendario' ? '#9c7206' : visualMeta.themeColor,
              '--tier-glow': visualMeta.glowColor,
            } as CSSProperties
          }
        >
          <header className="club-tier-stage" style={{ background: visualMeta.gradientCss }}>
            <div className="club-tier-stage__top">
              <div>
                <span className="club-tier-level">{plan.levelLabel || 'Nível'}</span>
                <h3 style={{ color: '#ffffff', marginBlockStart: '0.2rem' }}>{plan.name || visualMeta.name}</h3>
              </div>
              <div className="club-tier-emblem" aria-hidden="true">
                <Icon name={visualMeta.icon} filled size={24} />
              </div>
            </div>

            <p style={{ color: 'rgb(255 255 255 / 0.9)' }}>{plan.tagline}</p>

            <div>
              <div className="club-tier-price-row">
                <strong className="club-tier-price">{formatBrlFromCents(previewPriceCents)}</strong>
                <span style={{ fontSize: '0.88rem', color: 'rgb(255 255 255 / 0.9)' }}>
                  / {previewCycle === 'mensal' ? 'mês' : 'semestre'}
                </span>
              </div>
              {previewCycle === 'semestral' && (
                <span style={{ fontSize: '0.78rem', color: 'rgb(255 255 255 / 0.84)', display: 'block', marginBlockStart: '0.2rem' }}>
                  Equivalente a {formatBrlFromCents(monthlyEquivalentCents)}/mês
                </span>
              )}
            </div>
          </header>

          <div className="club-tier-body">
            <span className="club-perk-count">
              {previewPerks.length} benefícios incluídos
            </span>

            <ul className="club-perk-list">
              {previewPerks.map((perk, idx) => (
                  <li
                    key={`preview-${idx}`}
                    className="club-perk-item"
                    data-highlight={perk.isNewAtTier ? 'true' : 'false'}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        color: perk.isNewAtTier
                          ? plan.tier === 'lendario'
                            ? '#9c7206'
                            : visualMeta.themeColor
                          : 'var(--md-sys-color-primary)',
                        display: 'inline-flex',
                        paddingBlockStart: '0.1rem',
                      }}
                    >
                      <Icon name={perk.isNewAtTier ? perk.icon : 'check_circle'} filled={perk.isNewAtTier} size={18} />
                    </span>
                    <span>{perk.text}</span>
                  </li>
                ))}
            </ul>
          </div>

          {inheritedPerks.length > 0 && (
            <p className="text-muted" style={{ fontSize: '0.82rem', margin: 0 }}>
              + {inheritedPerks.length} benefício{inheritedPerks.length === 1 ? '' : 's'} herdado{inheritedPerks.length === 1 ? '' : 's'} de planos anteriores via &ldquo;Próximos&rdquo; (exibido{inheritedPerks.length === 1 ? '' : 's'} sem destaque na prévia e em /clube).
            </p>
          )}
        </article>
      </aside>

      {/* Seletor de ícone Material Symbols em <dialog> sem blur */}
      <M3Dialog
        open={iconPickerPerkIdx !== null}
        onClose={() => setIconPickerPerkIdx(null)}
        title="Escolher ícone do benefício"
      >
        <div style={{ display: 'grid', gap: '0.9rem' }}>
          <p className="text-muted" style={{ fontSize: '0.88rem', margin: 0 }}>
            Selecione um ícone Material Symbols para destacar este benefício no cartão do plano.
          </p>
          <div className="club-admin-icon-grid">
            {CURATED_PERK_ICONS.map((opt) => {
              const currentIcon =
                iconPickerPerkIdx !== null ? plan.perks[iconPickerPerkIdx]?.icon : '';
              return (
                <button
                  key={opt.name}
                  type="button"
                  className="club-admin-icon-option"
                  aria-label={opt.label}
                  title={opt.label}
                  aria-pressed={currentIcon === opt.name}
                  onClick={() => {
                    if (iconPickerPerkIdx !== null) {
                      updatePerk(iconPickerPerkIdx, { icon: opt.name });
                    }
                    setIconPickerPerkIdx(null);
                  }}
                >
                  <Icon name={opt.name} filled={currentIcon === opt.name} size={22} />
                </button>
              );
            })}
          </div>
        </div>
      </M3Dialog>
    </div>
  );
}
