import { useMemo, useState } from 'react';
import { useAppData } from '../context/AppDataContext';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { PublicAtasSection } from '../components/PublicAtasSection';
import { aggregateDirectionCategories } from '../lib/transparencyPosterGenerator';
import { buildTransparencyPeriodSummary } from '../lib/transparencyStats';
import { formatBrlFromCents, safeExternalUrl } from '../lib/validators';

export function TransparencyPage() {
  const { transparencyEntries, transparencyMeta, publicAtas } = useAppData();
  const [selectedPeriod, setSelectedPeriod] = useState('Todos');
  const [selectedType, setSelectedType] = useState<'todos' | 'receita' | 'despesa'>('todos');
  const [selectedCategory, setSelectedCategory] = useState('Todas');

  // KPIs principais: saldo atual em conta, entradas e saídas dos últimos 12 meses
  const { monthlyStats, regularEntries, secimedEditions } = useMemo(
    () => buildTransparencyPeriodSummary(transparencyEntries, 12),
    [transparencyEntries],
  );

  const periodOptions = useMemo(
    () => [
      ...monthlyStats.map((m) => ({ key: m.key, label: m.label, entries: m.entries })),
      ...secimedEditions.map((s) => ({ key: s.key, label: s.label, entries: s.entries })),
    ],
    [monthlyStats, secimedEditions],
  );

  const maxMonthlyVal = Math.max(1, ...monthlyStats.flatMap((m) => [m.receitas, m.despesas]));
  const maxMonthlyCount = Math.max(1, ...monthlyStats.map((m) => m.count));

  const incomeCategories = useMemo(
    () => aggregateDirectionCategories(regularEntries, 'receita'),
    [regularEntries],
  );

  const expenseCategories = useMemo(
    () => aggregateDirectionCategories(regularEntries, 'despesa'),
    [regularEntries],
  );

  const maxIncomeCat = Math.max(1, ...incomeCategories.map((c) => c.cents));
  const maxExpenseCat = Math.max(1, ...expenseCategories.map((c) => c.cents));

  const availableCategories = useMemo(
    () =>
      Array.from(new Set(transparencyEntries.map((e) => e.category).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b, 'pt-BR'),
      ),
    [transparencyEntries],
  );

  const filteredEntries = useMemo(() => {
    const baseEntries =
      selectedPeriod === 'Todos'
        ? transparencyEntries
        : periodOptions.find((p) => p.key === selectedPeriod)?.entries ?? [];
    return baseEntries
      .filter((e) => selectedType === 'todos' || e.type === selectedType)
      .filter((e) => selectedCategory === 'Todas' || e.category === selectedCategory)
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [transparencyEntries, periodOptions, selectedPeriod, selectedType, selectedCategory]);

  const totalReceitasPeriod = regularEntries
    .filter((e) => e.type === 'receita')
    .reduce((s, e) => s + e.amountCents, 0);
  const totalDespesasPeriod = regularEntries
    .filter((e) => e.type === 'despesa')
    .reduce((s, e) => s + e.amountCents, 0);

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '2rem' }}>
      <div className="m3-card m3-card--forest page-hero-card">
        <div className="page-hero-inner">
          <AnimatedClimateTitle tone="light" accessibleHeading="Transparência & Atas de Reunião">
            TRANSPARÊNCIA
          </AnimatedClimateTitle>
          <p className="page-hero-desc">
            Acompanhe mensalmente todas as receitas, investimentos em projetos, gastos por categoria e mapa de calor das
            movimentações do CAMBLU e da SECIMED.
          </p>

          <div className="page-hero-actions">
            <a
              href="#atas-publicadas"
              className="m3-btn m3-btn--gold btn-primary-25d"
            >
              <Icon name="history_edu" size={19} />
              <span>Atas de Reunião{publicAtas.length > 0 ? ` (${publicAtas.length})` : ''}</span>
            </a>
            {transparencyMeta.driveMinutesUrl && (
              <a
                href={safeExternalUrl(transparencyMeta.driveMinutesUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="m3-btn m3-btn--outlined"
                style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.36)' }}
              >
                <Icon name="folder_shared" size={19} />
                <span>Pasta do Drive</span>
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Atas de Reunião Publicadas na Plataforma (ABNT + Assinaturas) */}
      <PublicAtasSection atas={publicAtas} driveMinutesUrl={transparencyMeta.driveMinutesUrl} />

      {/* KPIs principais da transparência financeira */}
      <div className="grid-cards">
        <div className="m3-card m3-card--forest">
          <span className="m3-label-small" style={{ color: '#dceddf' }}>
            Saldo Atual em Conta
          </span>
          <strong style={{ display: 'block', fontSize: '2rem', marginBlockStart: '0.25rem', color: '#ffffff' }}>
            {formatBrlFromCents(transparencyMeta.currentBalanceCents)}
          </strong>
        </div>
        <div className="m3-card m3-card--tonal">
          <span className="m3-label-small" style={{ color: 'var(--md-sys-color-success)' }}>
            Total de Entradas (Últimos 12 meses)
          </span>
          <strong style={{ display: 'block', fontSize: '2rem', marginBlockStart: '0.25rem' }}>
            {formatBrlFromCents(totalReceitasPeriod)}
          </strong>
        </div>
        <div className="m3-card m3-card--tonal">
          <span className="m3-label-small" style={{ color: 'var(--camblu-action-blue)' }}>
            Total de Saídas / Investimentos (Últimos 12 meses)
          </span>
          <strong style={{ display: 'block', fontSize: '2rem', marginBlockStart: '0.25rem' }}>
            {formatBrlFromCents(totalDespesasPeriod)}
          </strong>
        </div>
      </div>

      {/* Gráfico mensal: Entradas x Saídas por Mês (Últimos 12 meses, mais recente -> mais antigo) */}
      <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div>
          <h2>Entradas x Saídas por Mês (Últimos 12 meses)</h2>
          <p className="text-muted">
            Comparativo mensal do fluxo de caixa operacional (do mês mais recente ao mais antigo, sem SECIMED).
          </p>
        </div>
        <div style={{ display: 'grid', gap: '0.65rem' }}>
          {monthlyStats.map((m) => (
            <div key={m.key} style={{ display: 'grid', gap: '0.25rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                <strong>{m.label}</strong>
                <span>
                  +{formatBrlFromCents(m.receitas)} / -{formatBrlFromCents(m.despesas)}
                </span>
              </div>
              <div style={{ display: 'grid', gap: '0.2rem' }}>
                <div
                  style={{
                    blockSize: '8px',
                    inlineSize: `${Math.max(2, (m.receitas / maxMonthlyVal) * 100)}%`,
                    borderRadius: '9999px',
                    background: 'var(--md-sys-color-success)',
                  }}
                  title={`Receitas: ${formatBrlFromCents(m.receitas)}`}
                />
                <div
                  style={{
                    blockSize: '8px',
                    inlineSize: `${Math.max(2, (m.despesas / maxMonthlyVal) * 100)}%`,
                    borderRadius: '9999px',
                    background: 'var(--camblu-action-blue)',
                  }}
                  title={`Despesas: ${formatBrlFromCents(m.despesas)}`}
                />
              </div>
            </div>
          ))}
        </div>
      </article>

      {/* Gráficos por Categoria Unificada (Entradas e Saídas) */}
      <div className="grid-two">
        <article className="m3-card" style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
          <div>
            <h2>Entradas por Categoria</h2>
            <p className="text-muted">
              Origens das receitas agrupadas em {incomeCategories.length} categorias consolidadas.
            </p>
          </div>
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {incomeCategories.map((c) => (
              <div key={`in-${c.label}`} style={{ display: 'grid', gap: '0.25rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', fontSize: '0.86rem' }}>
                  <strong>
                    {c.label} <span className="text-muted">({c.percent}%)</span>
                  </strong>
                  <span>{formatBrlFromCents(c.cents)}</span>
                </div>
                <div
                  style={{
                    blockSize: '10px',
                    inlineSize: '100%',
                    borderRadius: '9999px',
                    background: 'var(--md-sys-color-surface-container-high)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      blockSize: '100%',
                      inlineSize: `${Math.max(3, Math.min(100, (c.cents / maxIncomeCat) * 100))}%`,
                      background: 'var(--md-sys-color-success)',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </article>

        <article className="m3-card" style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
          <div>
            <h2>Saídas por Categoria</h2>
            <p className="text-muted">
              Investimentos e custeio agrupados em {expenseCategories.length} categorias consolidadas.
            </p>
          </div>
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {expenseCategories.map((c) => (
              <div key={`out-${c.label}`} style={{ display: 'grid', gap: '0.25rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', fontSize: '0.86rem' }}>
                  <strong>
                    {c.label} <span className="text-muted">({c.percent}%)</span>
                  </strong>
                  <span>{formatBrlFromCents(c.cents)}</span>
                </div>
                <div
                  style={{
                    blockSize: '10px',
                    inlineSize: '100%',
                    borderRadius: '9999px',
                    background: 'var(--md-sys-color-surface-container-high)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      blockSize: '100%',
                      inlineSize: `${Math.max(3, Math.min(100, (c.cents / maxExpenseCat) * 100))}%`,
                      background: 'var(--camblu-action-blue)',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </article>
      </div>

      {/* Heatmap de Meses com mais Entradas e Saídas (Últimos 12 meses, sem SECIMED) */}
      <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div>
          <h2>Heatmap de Intensidade Financeira por Mês</h2>
          <p className="text-muted">
            Intensidade visual dos últimos 12 meses regulares (do mais recente ao mais antigo, desconsiderando SECIMED).
          </p>
        </div>

        <div className="table-wrapper">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Período</th>
                <th scope="col" style={{ textAlign: 'center' }}>Entradas</th>
                <th scope="col" style={{ textAlign: 'center' }}>Saídas</th>
                <th scope="col" style={{ textAlign: 'center' }}>Lançamentos</th>
              </tr>
            </thead>
            <tbody>
              {monthlyStats.map((m) => {
                const inAlpha = 0.12 + 0.78 * (m.receitas / maxMonthlyVal);
                const outAlpha = 0.12 + 0.78 * (m.despesas / maxMonthlyVal);
                const countAlpha = 0.12 + 0.78 * (m.count / maxMonthlyCount);
                return (
                  <tr key={m.key}>
                    <th scope="row">{m.label}</th>
                    <td
                      style={{
                        textAlign: 'center',
                        background: `rgb(20 108 67 / ${inAlpha.toFixed(2)})`,
                        color: inAlpha > 0.48 ? '#ffffff' : 'inherit',
                        fontWeight: 650,
                      }}
                    >
                      {formatBrlFromCents(m.receitas)}
                    </td>
                    <td
                      style={{
                        textAlign: 'center',
                        background: `rgb(179 38 30 / ${outAlpha.toFixed(2)})`,
                        color: outAlpha > 0.48 ? '#ffffff' : 'inherit',
                        fontWeight: 650,
                      }}
                    >
                      {formatBrlFromCents(m.despesas)}
                    </td>
                    <td
                      style={{
                        textAlign: 'center',
                        background: `rgb(59 130 247 / ${countAlpha.toFixed(2)})`,
                        color: countAlpha > 0.48 ? '#ffffff' : 'inherit',
                        fontWeight: 650,
                      }}
                    >
                      {m.count}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </article>

      {/* Sessão separada da SECIMED para não distorcer os gráficos mensais */}
      {secimedEditions.length > 0 && (
        <article className="m3-card" style={{ display: 'grid', gap: '1.25rem' }}>
          <div>
            <h2>SECIMED</h2>
            <p className="text-muted">
              Os números da Semana Científica de Medicina são exibidos em seção própria por ano de edição para não
              distorcer a escala dos meses regulares.
            </p>
          </div>

          <div style={{ display: 'grid', gap: '1.25rem' }}>
            {secimedEditions.map((ed) => {
              const secInCats = aggregateDirectionCategories(ed.entries, 'receita');
              const secOutCats = aggregateDirectionCategories(ed.entries, 'despesa');
              const maxSecIn = Math.max(1, ...secInCats.map((c) => c.cents));
              const maxSecOut = Math.max(1, ...secOutCats.map((c) => c.cents));
              const netPrefix = ed.netCents >= 0 ? '+' : '-';

              return (
                <section
                  key={ed.key}
                  className="m3-card m3-card--tonal"
                  style={{ display: 'grid', gap: '1rem' }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.5rem',
                    }}
                  >
                    <h3 style={{ margin: 0 }}>{ed.label}</h3>
                    <span className="m3-badge">{ed.count} lançamentos</span>
                  </div>

                  <div className="grid-cards">
                    <div className="m3-card" style={{ padding: '0.9rem 1rem' }}>
                      <span className="m3-label-small" style={{ color: 'var(--md-sys-color-success)' }}>
                        Entradas ({ed.label})
                      </span>
                      <strong style={{ display: 'block', fontSize: '1.35rem', marginBlockStart: '0.2rem' }}>
                        +{formatBrlFromCents(ed.receitas)}
                      </strong>
                    </div>
                    <div className="m3-card" style={{ padding: '0.9rem 1rem' }}>
                      <span className="m3-label-small" style={{ color: 'var(--camblu-action-blue)' }}>
                        Saídas ({ed.label})
                      </span>
                      <strong style={{ display: 'block', fontSize: '1.35rem', marginBlockStart: '0.2rem' }}>
                        -{formatBrlFromCents(ed.despesas)}
                      </strong>
                    </div>
                    <div className="m3-card" style={{ padding: '0.9rem 1rem' }}>
                      <span className="m3-label-small text-muted">Resultado ({ed.label})</span>
                      <strong style={{ display: 'block', fontSize: '1.35rem', marginBlockStart: '0.2rem' }}>
                        {netPrefix}
                        {formatBrlFromCents(Math.abs(ed.netCents))}
                      </strong>
                    </div>
                  </div>

                  <div className="grid-two">
                    <div style={{ display: 'grid', gap: '0.6rem', alignContent: 'start' }}>
                      <strong>Entradas por Categoria ({ed.label})</strong>
                      {secInCats.map((c) => (
                        <div key={`${ed.key}-in-${c.label}`} style={{ display: 'grid', gap: '0.2rem' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', fontSize: '0.84rem' }}>
                            <span>
                              {c.label} <span className="text-muted">({c.percent}%)</span>
                            </span>
                            <strong>{formatBrlFromCents(c.cents)}</strong>
                          </div>
                          <div
                            style={{
                              blockSize: '8px',
                              inlineSize: '100%',
                              borderRadius: '9999px',
                              background: 'var(--md-sys-color-surface-container-high)',
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                blockSize: '100%',
                                inlineSize: `${Math.max(3, Math.min(100, (c.cents / maxSecIn) * 100))}%`,
                                background: 'var(--md-sys-color-success)',
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>

                    <div style={{ display: 'grid', gap: '0.6rem', alignContent: 'start' }}>
                      <strong>Saídas por Categoria ({ed.label})</strong>
                      {secOutCats.map((c) => (
                        <div key={`${ed.key}-out-${c.label}`} style={{ display: 'grid', gap: '0.2rem' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', fontSize: '0.84rem' }}>
                            <span>
                              {c.label} <span className="text-muted">({c.percent}%)</span>
                            </span>
                            <strong>{formatBrlFromCents(c.cents)}</strong>
                          </div>
                          <div
                            style={{
                              blockSize: '8px',
                              inlineSize: '100%',
                              borderRadius: '9999px',
                              background: 'var(--md-sys-color-surface-container-high)',
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                blockSize: '100%',
                                inlineSize: `${Math.max(3, Math.min(100, (c.cents / maxSecOut) * 100))}%`,
                                background: 'var(--camblu-action-blue)',
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        </article>
      )}

      {/* 10 Últimas Movimentações + Link para a Planilha Google Completa */}
      <article className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}>
          <div>
            <h2>Movimentações Registradas (10 mais recentes)</h2>
            <p className="text-muted">
              Exibindo {Math.min(10, filteredEntries.length)} de {filteredEntries.length} movimentações neste filtro.
            </p>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <select
              className="m3-select"
              style={{ inlineSize: 'auto' }}
              aria-label="Filtrar por mês ou edição"
              value={selectedPeriod}
              onChange={(e) => setSelectedPeriod(e.target.value)}
            >
              <option value="Todos">Todos os períodos</option>
              {periodOptions.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
            <select
              className="m3-select"
              style={{ inlineSize: 'auto' }}
              aria-label="Filtrar por tipo de movimentação"
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value as typeof selectedType)}
            >
              <option value="todos">Entradas e Saídas</option>
              <option value="receita">Apenas Entradas</option>
              <option value="despesa">Apenas Saídas</option>
            </select>
            <select
              className="m3-select"
              style={{ inlineSize: 'auto' }}
              aria-label="Filtrar por categoria"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
            >
              <option value="Todas">Todas as categorias ({availableCategories.length})</option>
              {availableCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="table-wrapper">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Aba</th>
                <th scope="col">Categoria</th>
                <th scope="col">Descrição</th>
                <th scope="col" style={{ textAlign: 'end' }}>Valor</th>
              </tr>
            </thead>
            <tbody>
              {filteredEntries.slice(0, 10).map((e) => (
                <tr key={e.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{e.date}</td>
                  <td>{e.sheet}</td>
                  <td>
                    <span className="m3-badge">{e.category}</span>
                  </td>
                  <td>{e.description}</td>
                  <td
                    style={{
                      textAlign: 'end',
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      color: e.type === 'receita' ? 'var(--md-sys-color-success)' : 'var(--md-sys-color-on-surface)',
                    }}
                  >
                    {e.type === 'receita' ? '+' : '-'}
                    {formatBrlFromCents(e.amountCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {transparencyMeta.spreadsheetUrl && (
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <a
              href={safeExternalUrl(transparencyMeta.spreadsheetUrl)}
              target="_blank"
              rel="noreferrer"
              className="m3-btn m3-btn--blue"
            >
              <Icon name="table_view" size={18} />
              <span>Ver mais na planilha completa (Google Sheets)</span>
            </a>
          </div>
        )}
      </article>
    </section>
  );
}
