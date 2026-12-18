import { Icon } from '../../Icon';
import { CLUB_PLANS, PAID_MEMBERSHIP_TIERS } from '../../../lib/clubPricing';
import type { ClubComparisonRow, ClubPlanConfigEntry, PaidMembershipTier } from '../../../types/domain';

type CellMode = 'false' | 'true' | 'text';

function getCellMode(cell: string | boolean): CellMode {
  if (typeof cell === 'string') return 'text';
  return cell ? 'true' : 'false';
}

interface ClubComparisonEditorProps {
  rows: ClubComparisonRow[];
  plans: Record<PaidMembershipTier, ClubPlanConfigEntry>;
  syncingAi?: boolean;
  onSyncWithAi?: () => void;
  onChange: (nextRows: ClubComparisonRow[]) => void;
}

export function ClubComparisonEditor({
  rows,
  plans,
  syncingAi = false,
  onSyncWithAi,
  onChange,
}: ClubComparisonEditorProps) {
  const updateRow = (index: number, patch: Partial<ClubComparisonRow>) => {
    onChange(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const moveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(next);
  };

  const removeRow = (index: number) => {
    onChange(rows.filter((_, i) => i !== index));
  };

  const addRow = () => {
    if (rows.length >= 30) return;
    onChange([
      ...rows,
      {
        feature: '',
        comum: false,
        raro: true,
        epico: true,
        lendario: true,
      },
    ]);
  };

  const handleModeChange = (rowIdx: number, tier: PaidMembershipTier, mode: CellMode) => {
    if (mode === 'true') {
      updateRow(rowIdx, { [tier]: true });
    } else if (mode === 'false') {
      updateRow(rowIdx, { [tier]: false });
    } else {
      const currentVal = rows[rowIdx][tier];
      updateRow(rowIdx, { [tier]: typeof currentVal === 'string' && currentVal ? currentVal : '10% off' });
    }
  };

  return (
    <article className="m3-card m3-motion-panel" style={{ display: 'grid', gap: '1rem' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
        <div>
          <h2 style={{ fontSize: '1.15rem' }}>Tabela comparativa de /clube ({rows.length}/30)</h2>
          <p className="text-muted" style={{ fontSize: '0.88rem' }}>
            Atualizada automaticamente a partir dos descontos e benefícios (incluindo &ldquo;Próximos&rdquo;) e verificada com IA ao salvar. Você também pode sincronizar agora ou ajustar linhas manualmente.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
          {onSyncWithAi && (
            <button
              type="button"
              className="m3-btn"
              style={{
                minBlockSize: '38px',
                backgroundColor: '#7c3aed',
                color: '#ffffff',
              }}
              disabled={syncingAi}
              onClick={onSyncWithAi}
            >
              <Icon name="auto_awesome" size={18} />
              <span>{syncingAi ? 'Verificando com IA...' : 'Sincronizar com IA'}</span>
            </button>
          )}
          <button
            type="button"
            className="m3-btn m3-btn--tonal"
            style={{ minBlockSize: '38px' }}
            disabled={rows.length >= 30}
            onClick={addRow}
          >
            <Icon name="add" size={18} />
            <span>Adicionar linha</span>
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="m3-card m3-card--tonal" style={{ textAlign: 'center', padding: '1.5rem' }}>
          <p className="text-muted" style={{ margin: 0 }}>
            Nenhuma linha configurada na tabela comparativa. Clique em &ldquo;Adicionar linha&rdquo; para começar.
          </p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: '0.85rem' }}>
          {rows.map((row, rowIdx) => (
            <div key={`compare-row-${rowIdx}`} className="club-admin-compare-row">
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.55rem' }}>
                <input
                  type="text"
                  maxLength={180}
                  className="m3-input"
                  style={{ flex: '1 1 18rem', fontWeight: 600 }}
                  placeholder="Nome do benefício / vantagem na tabela..."
                  aria-label={`Descrição da linha ${rowIdx + 1} da tabela comparativa`}
                  value={row.feature}
                  onChange={(e) => updateRow(rowIdx, { feature: e.target.value })}
                />

                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                  <button
                    type="button"
                    className="m3-icon-btn"
                    aria-label="Mover linha para cima"
                    disabled={rowIdx === 0}
                    onClick={() => moveRow(rowIdx, -1)}
                  >
                    <Icon name="arrow_upward" size={18} />
                  </button>
                  <button
                    type="button"
                    className="m3-icon-btn"
                    aria-label="Mover linha para baixo"
                    disabled={rowIdx === rows.length - 1}
                    onClick={() => moveRow(rowIdx, 1)}
                  >
                    <Icon name="arrow_downward" size={18} />
                  </button>
                  <button
                    type="button"
                    className="m3-icon-btn"
                    aria-label="Remover linha"
                    onClick={() => removeRow(rowIdx)}
                  >
                    <Icon name="delete" size={18} />
                  </button>
                </div>
              </div>

              <div className="club-admin-compare-cells">
                {PAID_MEMBERSHIP_TIERS.map((tier) => {
                  const visual = CLUB_PLANS.find((p) => p.tier === tier)!;
                  const cellVal = row[tier];
                  const mode = getCellMode(cellVal);
                  const tierLabel = plans[tier]?.name || visual.name;

                  return (
                    <div key={tier} className="club-admin-compare-cell">
                      <span
                        style={{
                          fontSize: '0.8rem',
                          fontWeight: 720,
                          color: tier === 'lendario' ? '#9c7206' : visual.themeColor,
                        }}
                      >
                        {tierLabel}
                      </span>

                      <select
                        className="m3-input"
                        style={{ paddingBlock: '0.35rem', fontSize: '0.84rem' }}
                        aria-label={`Disponibilidade de "${row.feature || `linha ${rowIdx + 1}`}" no plano ${tierLabel}`}
                        value={mode}
                        onChange={(e) => handleModeChange(rowIdx, tier, e.target.value as CellMode)}
                      >
                        <option value="true">Incluído (check)</option>
                        <option value="false">Não incluído (—)</option>
                        <option value="text">Texto personalizado</option>
                      </select>

                      {mode === 'text' && (
                        <input
                          type="text"
                          maxLength={60}
                          className="m3-input"
                          style={{ paddingBlock: '0.35rem', fontSize: '0.84rem' }}
                          placeholder="Ex.: 10% off"
                          aria-label={`Texto personalizado para ${tierLabel}`}
                          value={typeof cellVal === 'string' ? cellVal : ''}
                          onChange={(e) => updateRow(rowIdx, { [tier]: e.target.value })}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}
