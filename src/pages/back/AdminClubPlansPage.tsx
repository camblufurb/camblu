import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon';
import { M3Dialog } from '../../components/M3Dialog';
import { useToast } from '../../components/ToastProvider';
import { ClubComparisonEditor } from '../../components/admin/club/ClubComparisonEditor';
import { ClubTierEditorCard } from '../../components/admin/club/ClubTierEditorCard';
import { useAppData } from '../../context/AppDataContext';
import {
  buildDeterministicComparisonRows,
  requestClubComparisonVerification,
} from '../../lib/clubComparison';
import {
  CLUB_MAX_PRICE_CENTS,
  CLUB_MIN_PRICE_CENTS,
  CLUB_PLANS,
  getInheritedPerksForTier,
  normalizeClubConfig,
  PAID_MEMBERSHIP_TIERS,
} from '../../lib/clubPricing';
import { formatBrlFromCents } from '../../lib/validators';
import type { ClubConfig, ClubPlanConfigEntry, PaidMembershipTier } from '../../types/domain';

type ConfigSectionTab = 'tiers' | 'comparison';

function serializeEditableConfig(config: ClubConfig): string {
  return JSON.stringify({
    plans: config.plans,
    comparisonRows: config.comparisonRows,
  });
}

export function AdminClubPlansPage() {
  const { clubConfig, saveClubConfig, resetClubConfig } = useAppData();
  const { notify } = useToast();

  const [sectionTab, setSectionTab] = useState<ConfigSectionTab>('tiers');
  const [selectedTier, setSelectedTier] = useState<PaidMembershipTier>('comum');
  const [draft, setDraft] = useState<ClubConfig>(() => normalizeClubConfig(clubConfig));
  const [baselineKey, setBaselineKey] = useState(() => serializeEditableConfig(normalizeClubConfig(clubConfig)));
  const [saving, setSaving] = useState(false);
  const [syncingComparison, setSyncingComparison] = useState(false);
  const [manualComparisonEdited, setManualComparisonEdited] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const liveSerialized = useMemo(() => serializeEditableConfig(normalizeClubConfig(clubConfig)), [clubConfig]);
  const draftSerialized = useMemo(() => serializeEditableConfig(draft), [draft]);
  const isDirty = draftSerialized !== baselineKey;

  // Atualiza rascunho se o snapshot do Firestore chegar antes de qualquer edição local
  useEffect(() => {
    if (!isDirty && liveSerialized !== baselineKey) {
      const normalized = normalizeClubConfig(clubConfig);
      setDraft(normalized);
      setBaselineKey(liveSerialized);
    }
  }, [clubConfig, isDirty, liveSerialized, baselineKey]);

  const handlePlanChange = (tier: PaidMembershipTier, nextPlan: ClubPlanConfigEntry) => {
    setDraft((prev) => {
      const nextPlans = {
        ...prev.plans,
        [tier]: nextPlan,
      };
      return {
        ...prev,
        plans: nextPlans,
        ...(manualComparisonEdited
          ? {}
          : { comparisonRows: buildDeterministicComparisonRows(nextPlans) }),
      };
    });
  };

  const handleSyncComparisonWithAi = async () => {
    setSyncingComparison(true);
    try {
      const deterministicRows = buildDeterministicComparisonRows(draft.plans);
      const verified = await requestClubComparisonVerification({
        plans: draft.plans,
        deterministicRows,
      });
      setDraft((prev) => ({
        ...prev,
        comparisonRows: verified.rows,
      }));
      setManualComparisonEdited(false);
      notify(
        verified.verifiedByAi
          ? verified.summary || 'Tabela comparativa atualizada e verificada com IA!'
          : 'Tabela comparativa atualizada de forma determinística.',
        verified.verifiedByAi ? 'success' : 'info',
      );
    } finally {
      setSyncingComparison(false);
    }
  };

  const handleDiscard = () => {
    const clean = normalizeClubConfig(clubConfig);
    setDraft(clean);
    setBaselineKey(serializeEditableConfig(clean));
    setManualComparisonEdited(false);
    notify('Alterações descartadas.', 'info');
  };

  const handleSave = async () => {
    for (const tier of PAID_MEMBERSHIP_TIERS) {
      const p = draft.plans[tier];
      if (!p.name.trim()) {
        setSectionTab('tiers');
        setSelectedTier(tier);
        notify(`Informe o nome do plano (${tier}).`, 'error');
        return;
      }
      if (p.monthlyCents < CLUB_MIN_PRICE_CENTS || p.monthlyCents > CLUB_MAX_PRICE_CENTS) {
        setSectionTab('tiers');
        setSelectedTier(tier);
        notify(`O valor mensal de ${p.name} deve estar entre R$ 0,50 e R$ 10.000,00.`, 'error');
        return;
      }
      if (p.semesterCents < CLUB_MIN_PRICE_CENTS || p.semesterCents > CLUB_MAX_PRICE_CENTS) {
        setSectionTab('tiers');
        setSelectedTier(tier);
        notify(`O valor semestral de ${p.name} deve estar entre R$ 0,50 e R$ 10.000,00.`, 'error');
        return;
      }
      const validPerks = p.perks.filter((perk) => perk.text.trim().length > 0);
      if (validPerks.length === 0) {
        setSectionTab('tiers');
        setSelectedTier(tier);
        notify(`Adicione pelo menos 1 benefício preenchido no plano ${p.name}.`, 'error');
        return;
      }
    }

    setSaving(true);
    try {
      const cleanedPlans = {} as Record<PaidMembershipTier, ClubPlanConfigEntry>;
      for (const tier of PAID_MEMBERSHIP_TIERS) {
        const p = draft.plans[tier];
        cleanedPlans[tier] = {
          ...p,
          name: p.name.trim(),
          levelLabel: p.levelLabel.trim() || CLUB_PLANS.find((b) => b.tier === tier)!.levelLabel,
          tagline: p.tagline.trim(),
          perks: p.perks
            .map((perk) => ({
              text: perk.text.trim(),
              icon: perk.icon || 'check_circle',
              ...(perk.isNewAtTier ? { isNewAtTier: true } : {}),
              ...(perk.cascadeToHigherTiers ? { cascadeToHigherTiers: true } : {}),
            }))
            .filter((perk) => perk.text.length > 0),
        };
      }

      let finalRows = draft.comparisonRows
        .map((row) => ({
          ...row,
          feature: row.feature.trim(),
        }))
        .filter((row) => row.feature.length > 0);

      if (!manualComparisonEdited) {
        const deterministicRows = buildDeterministicComparisonRows(cleanedPlans);
        const verified = await requestClubComparisonVerification({
          plans: cleanedPlans,
          deterministicRows,
        });
        finalRows = verified.rows;
      }

      const nextConfig = normalizeClubConfig({
        plans: cleanedPlans,
        comparisonRows: finalRows,
        updatedAt: new Date().toISOString(),
      });

      await saveClubConfig(nextConfig);
      setDraft(nextConfig);
      setBaselineKey(serializeEditableConfig(nextConfig));
      setManualComparisonEdited(false);
      notify('Valores e benefícios do Clube CAMBLU salvos com sucesso!', 'success');
    } catch (err) {
      notify((err as Error).message || 'Não foi possível salvar a configuração do Clube.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmReset = async () => {
    setResetting(true);
    try {
      await resetClubConfig();
      setResetDialogOpen(false);
      notify('Planos e benefícios restaurados para os valores padrão.', 'info');
    } catch (err) {
      notify((err as Error).message || 'Erro ao restaurar padrões do Clube.', 'error');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="m3-motion-panel" style={{ display: 'grid', gap: '1.35rem' }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: '1rem' }}>
        <div style={{ display: 'grid', gap: '0.35rem' }}>
          <h1>Clube CAMBLU — Planos & Benefícios</h1>
          <p className="text-muted">
            Configure os valores mensais e semestrais, porcentagens automáticas de desconto e os benefícios exibidos em{' '}
            <code>/clube</code>.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
          <Link to="/clube" target="_blank" rel="noreferrer" className="m3-btn m3-btn--outlined" style={{ minBlockSize: '40px' }}>
            <Icon name="open_in_new" size={18} />
            <span>Ver /clube</span>
          </Link>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            style={{ minBlockSize: '40px' }}
            onClick={() => setResetDialogOpen(true)}
          >
            <Icon name="restart_alt" size={18} />
            <span>Restaurar padrões</span>
          </button>
          <button
            type="button"
            className="m3-btn m3-btn--blue btn-primary-25d"
            style={{ minBlockSize: '40px' }}
            disabled={saving || !isDirty}
            onClick={handleSave}
          >
            <Icon name="save" size={18} />
            <span>{saving ? 'Salvando...' : 'Salvar alterações'}</span>
          </button>
        </div>
      </header>

      {/* Aviso de regra de vigência de preços (grandfathering) */}
      <div className="club-admin-policy-banner" role="note">
        <Icon name="info" size={22} />
        <div style={{ display: 'grid', gap: '0.2rem', fontSize: '0.88rem' }}>
          <strong>Regra de vigência de preços garantida</strong>
          <span>
            Novos valores valem apenas para <strong>novas assinaturas</strong> e para quem cancelar/expirar e assinar
            novamente. Assinantes ativos mantêm automaticamente o preço antigo contratado, enquanto os benefícios e
            descontos atualizados passam a valer para toda a base.
          </span>
        </div>
      </div>

      {/* Abas deslizantes: Planos & Regras vs Tabela Comparativa */}
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
        <div
          role="tablist"
          aria-label="Seções de configuração do Clube"
          className="m3-segmented-track"
          style={
            {
              '--seg-count': 2,
              '--seg-index': sectionTab === 'tiers' ? 0 : 1,
            } as CSSProperties
          }
        >
          <span className="m3-segmented-pill" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            id="tab-club-config-tiers"
            className="m3-segmented-tab"
            aria-selected={sectionTab === 'tiers'}
            onClick={() => setSectionTab('tiers')}
          >
            <Icon name="workspace_premium" size={18} />
            <span>Planos & Regras (4)</span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-club-config-comparison"
            className="m3-segmented-tab"
            aria-selected={sectionTab === 'comparison'}
            onClick={() => setSectionTab('comparison')}
          >
            <Icon name="table_chart" size={18} />
            <span>Tabela Comparativa ({draft.comparisonRows.length})</span>
          </button>
        </div>

        {clubConfig.updatedAt && (
          <span className="text-muted" style={{ fontSize: '0.8rem' }}>
            Última atualização: {new Date(clubConfig.updatedAt).toLocaleString('pt-BR')}
          </span>
        )}
      </div>

      {/* Painel 1: Seleção de Nível + Editor do Nível */}
      <div
        role="tabpanel"
        aria-labelledby="tab-club-config-tiers"
        hidden={sectionTab !== 'tiers'}
      >
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div className="club-admin-tier-tabs" role="tablist" aria-label="Selecionar nível do Clube para editar">
            {PAID_MEMBERSHIP_TIERS.map((tier) => {
              const visual = CLUB_PLANS.find((p) => p.tier === tier)!;
              const entry = draft.plans[tier];
              const isSelected = selectedTier === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className="club-admin-tier-tab"
                  style={{ '--tier-color': visual.themeColor } as CSSProperties}
                  onClick={() => setSelectedTier(tier)}
                >
                  <div className="club-admin-tier-tab__head">
                    <span
                      className="club-admin-tier-tab__name"
                      style={{ color: tier === 'lendario' ? '#9c7206' : visual.themeColor }}
                    >
                      {entry.name || visual.name}
                    </span>
                    <Icon name={visual.icon} filled={isSelected} size={19} />
                  </div>
                  <span className="club-admin-tier-tab__price">
                    {formatBrlFromCents(entry.monthlyCents)}/mês · {formatBrlFromCents(entry.semesterCents)}/sem
                  </span>
                </button>
              );
            })}
          </div>

          <ClubTierEditorCard
            plan={draft.plans[selectedTier]}
            inheritedPerks={getInheritedPerksForTier(draft.plans, selectedTier)}
            onChange={(nextPlan) => handlePlanChange(selectedTier, nextPlan)}
          />
        </div>
      </div>

      {/* Painel 2: Editor da Tabela Comparativa */}
      <div
        role="tabpanel"
        aria-labelledby="tab-club-config-comparison"
        hidden={sectionTab !== 'comparison'}
      >
        <ClubComparisonEditor
          rows={draft.comparisonRows}
          plans={draft.plans}
          syncingAi={syncingComparison}
          onSyncWithAi={handleSyncComparisonWithAi}
          onChange={(nextRows) => {
            setManualComparisonEdited(true);
            setDraft((prev) => ({ ...prev, comparisonRows: nextRows }));
          }}
        />
      </div>

      {/* Barra flutuante One UI frosted pill quando houver alterações pendentes */}
      <div
        className="club-admin-save-bar"
        data-visible={isDirty ? 'true' : 'false'}
        role="status"
        aria-live="polite"
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', fontWeight: 620, fontSize: '0.9rem' }}>
          <Icon name="edit_note" size={20} className="m3-badge--blue" />
          <span>Você tem alterações não salvas nos planos do Clube</span>
        </span>
        <div style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center' }}>
          <button
            type="button"
            className="m3-btn m3-btn--outlined"
            style={{ minBlockSize: '36px', paddingInline: '0.9rem' }}
            disabled={saving}
            onClick={handleDiscard}
          >
            Descartar
          </button>
          <button
            type="button"
            className="m3-btn m3-btn--blue btn-primary-25d"
            style={{ minBlockSize: '36px', paddingInline: '1rem' }}
            disabled={saving}
            onClick={handleSave}
          >
            <Icon name="save" size={17} />
            <span>{saving ? 'Salvando...' : 'Salvar agora'}</span>
          </button>
        </div>
      </div>

      {/* Confirmação sem blur para restaurar padrões */}
      <M3Dialog
        open={resetDialogOpen}
        onClose={() => !resetting && setResetDialogOpen(false)}
        title="Restaurar valores e benefícios padrão?"
      >
        <div style={{ display: 'grid', gap: '1rem' }}>
          <p style={{ margin: 0 }}>
            Todos os 4 níveis do Clube (Comum, Raro, Épico e Lendário), suas regras automáticas de desconto e a tabela
            comparativa voltarão para a configuração original do portal. Assinaturas ativas existentes não serão
            alteradas no Stripe.
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.55rem' }}>
            <button
              type="button"
              className="m3-btn m3-btn--outlined"
              disabled={resetting}
              onClick={() => setResetDialogOpen(false)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="m3-btn m3-btn--blue"
              disabled={resetting}
              onClick={handleConfirmReset}
            >
              <Icon name="restart_alt" size={18} />
              <span>{resetting ? 'Restaurando...' : 'Confirmar restauração'}</span>
            </button>
          </div>
        </div>
      </M3Dialog>
    </div>
  );
}
