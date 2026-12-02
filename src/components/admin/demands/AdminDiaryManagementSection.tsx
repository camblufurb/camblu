import { Link } from 'react-router-dom';
import { Icon } from '../../Icon';
import { DEMAND_STATUS_META, formatDemandDateTime } from '../../../lib/demands';
import { renderWithRedactedPills } from './redactedText';
import type { DemandSubmission } from '../../../types/domain';

interface AdminDiaryManagementSectionProps {
  publishedDemands: DemandSubmission[];
  onBackToProcesses: () => void;
  onEditEntry: (entry: DemandSubmission) => void;
  onRequestDeleteEntry: (entry: DemandSubmission) => void;
}

export function AdminDiaryManagementSection({
  publishedDemands,
  onBackToProcesses,
  onEditEntry,
  onRequestDeleteEntry,
}: AdminDiaryManagementSectionProps) {
  return (
    <section className="m3-motion-panel" aria-label="Gerenciar publicações do Diário Oficial" style={{ display: 'grid', gap: '1rem' }}>
      <div className="m3-card" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.85rem', padding: '1rem 1.2rem' }}>
        <div style={{ display: 'grid', gap: '0.2rem' }}>
          <h2 style={{ margin: 0, fontSize: '1.15rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="newspaper" size={20} />
            <span>Publicações do Diário Oficial ({publishedDemands.length})</span>
          </h2>
          <p className="text-muted" style={{ margin: 0, fontSize: '0.86rem' }}>
            Edite o texto anonimizado ou remova publicações exibidas em <code>/diario-oficial</code>.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
          <button type="button" className="m3-btn m3-btn--outlined" onClick={onBackToProcesses}>
            <Icon name="arrow_back" size={18} />
            <span>Voltar aos Processos</span>
          </button>
          <Link to="/diario-oficial" className="m3-btn m3-btn--tonal">
            <Icon name="open_in_new" size={18} />
            <span>Abrir Página Pública</span>
          </Link>
        </div>
      </div>

      {publishedDemands.length === 0 ? (
        <article className="m3-card" style={{ textAlign: 'center', padding: '2.2rem 1.5rem' }}>
          <Icon name="newspaper" size={40} className="text-muted" />
          <h3 style={{ marginBlockStart: '0.6rem', marginBlockEnd: '0.35rem' }}>Nenhuma publicação no Diário Oficial</h3>
          <p className="text-muted" style={{ margin: 0 }}>
            Finalize um protocolo com publicação habilitada ou clique em &ldquo;Diário Oficial&rdquo; dentro de um processo para publicar.
          </p>
        </article>
      ) : (
        <div style={{ display: 'grid', gap: '1rem' }}>
          {publishedDemands.map((entry) => {
            const statusMeta = DEMAND_STATUS_META[entry.status];
            return (
              <article key={entry.id} className="m3-card" style={{ display: 'grid', gap: '0.85rem', padding: '1.15rem 1.25rem' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem' }}>
                  <div style={{ display: 'grid', gap: '0.35rem' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                      <span className="camblu-diary-protocol">{entry.protocolNumber}</span>
                      <span className="m3-chip">{entry.topic}</span>
                      <span className={`eproc-badge eproc-badge--${statusMeta.badgeTone}`}>
                        {statusMeta.shortLabel}
                      </span>
                      {entry.turma && <span className="m3-chip">{entry.turma}</span>}
                    </div>
                    <h3 style={{ margin: 0, fontSize: '1.05rem' }}>{entry.subject || entry.topic}</h3>
                    <span className="text-muted" style={{ fontSize: '0.8rem' }}>
                      Publicado em {formatDemandDateTime(entry.publishedAt || entry.updatedAt)}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <button type="button" className="m3-btn m3-btn--outlined" onClick={() => onEditEntry(entry)}>
                      <Icon name="edit" size={18} />
                      <span>Editar</span>
                    </button>
                    <button
                      type="button"
                      className="m3-btn m3-btn--outlined"
                      style={{ color: 'var(--md-sys-color-error)', borderColor: 'color-mix(in srgb, var(--md-sys-color-error) 45%, transparent)' }}
                      onClick={() => onRequestDeleteEntry(entry)}
                    >
                      <Icon name="delete" size={18} />
                      <span>Apagar</span>
                    </button>
                  </div>
                </div>

                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  <div className="camblu-diary-box">
                    <span className="m3-label-small text-muted">Síntese do processo e dos autos</span>
                    <p style={{ margin: '0.3rem 0 0', whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>
                      {renderWithRedactedPills(entry.publicDemandText || entry.message)}
                    </p>
                  </div>

                  {entry.publicResolutionText && (
                    <div className="camblu-diary-box camblu-diary-box--resolution">
                      <span className="m3-label-small text-muted">Resolução / Encaminhamento</span>
                      <p style={{ margin: '0.3rem 0 0', whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>
                        {renderWithRedactedPills(entry.publicResolutionText)}
                      </p>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
