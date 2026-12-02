import type { computeDemandsAdminSummary } from '../../../lib/demands';

interface AdminDemandsKpisProps {
  summary: ReturnType<typeof computeDemandsAdminSummary>;
}

export function AdminDemandsKpis({ summary }: AdminDemandsKpisProps) {
  return (
    <section className="admin-eproc-kpis" aria-label="Indicadores de Demandas">
      <div className="m3-card admin-eproc-kpi">
        <span className="m3-label-small text-muted">Total de Processos</span>
        <strong className="admin-eproc-kpi-val">{summary.total}</strong>
        <span className="text-muted" style={{ fontSize: '0.78rem' }}>
          {summary.cambluMulher} CAMBLU Mulher
        </span>
      </div>

      <div
        className="m3-card admin-eproc-kpi"
        style={{ borderColor: summary.needsAdminAction > 0 ? 'var(--camblu-action-blue)' : undefined }}
      >
        <span className="m3-label-small text-muted">Ação da Diretoria</span>
        <strong className="admin-eproc-kpi-val" style={{ color: 'var(--camblu-action-blue)' }}>
          {summary.needsAdminAction}
        </strong>
        <span className="text-muted" style={{ fontSize: '0.78rem' }}>
          {summary.recebida} novas · {summary.emAndamento} em fluxo
        </span>
      </div>

      <div className="m3-card admin-eproc-kpi">
        <span className="m3-label-small text-muted">Aguardando Aluno</span>
        <strong className="admin-eproc-kpi-val">{summary.aguardandoUsuario}</strong>
        <span className="text-muted" style={{ fontSize: '0.78rem' }}>
          Docs / respostas pendentes
        </span>
      </div>

      <div
        className="m3-card admin-eproc-kpi"
        style={{ borderColor: summary.emRevisao > 0 ? 'var(--md-sys-color-error)' : undefined }}
      >
        <span className="m3-label-small text-muted">Em Revisão</span>
        <strong
          className="admin-eproc-kpi-val"
          style={{ color: summary.emRevisao > 0 ? 'var(--md-sys-color-error)' : undefined }}
        >
          {summary.emRevisao}
        </strong>
        <span className="text-muted" style={{ fontSize: '0.78rem' }}>
          Reabertas com comentário
        </span>
      </div>

      <div className="m3-card admin-eproc-kpi">
        <span className="m3-label-small text-muted">Finalizadas</span>
        <strong className="admin-eproc-kpi-val" style={{ color: 'var(--md-sys-color-success)' }}>
          {summary.finalizada}
        </strong>
        <span className="text-muted" style={{ fontSize: '0.78rem' }}>
          {summary.averageRating !== null
            ? `Nota média ${summary.averageRating}/5 (${summary.evaluatedCount})`
            : 'Sem avaliações ainda'}
        </span>
      </div>
    </section>
  );
}
