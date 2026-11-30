import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAppData } from '../context/AppDataContext';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { DEMAND_STATUS_META, DEMAND_TOPICS, formatDemandDateTime } from '../lib/demands';
import type { DemandStatus, DemandTopic } from '../types/domain';

function renderWithRedactions(text: string) {
  const parts = String(text || '').split(/(\[REDACTED\])/g);
  return parts.map((part, idx) =>
    part === '[REDACTED]' ? (
      <span key={idx} className="eproc-redacted-tag" title="Informação ocultada para proteção de privacidade">
        [REDACTED]
      </span>
    ) : (
      <Fragment key={idx}>{part}</Fragment>
    ),
  );
}

export function OfficialDiaryPage() {
  const { publicDiary } = useAppData();
  const [searchQuery, setSearchQuery] = useState('');
  const [topicFilter, setTopicFilter] = useState<DemandTopic | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'finalizada' | 'em_andamento'>('all');

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return publicDiary.filter((entry) => {
      if (topicFilter !== 'all' && entry.topic !== topicFilter) return false;
      if (statusFilter === 'finalizada' && entry.status !== 'finalizada') return false;
      if (statusFilter === 'em_andamento' && entry.status === 'finalizada') return false;
      if (!q) return true;
      const haystack = [
        entry.protocolNumber,
        entry.topic,
        entry.subject || '',
        entry.turma || '',
        entry.publicDemandText,
        entry.publicResolutionText || '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [publicDiary, searchQuery, topicFilter, statusFilter]);

  const resolvedCount = useMemo(
    () => publicDiary.filter((e) => e.status === 'finalizada').length,
    [publicDiary],
  );

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '1.75rem' }}>
      <div className="m3-card m3-card--forest page-hero-card">
        <div className="page-hero-inner">
          <span className="m3-label-large" style={{ color: '#f1de97', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
            <Icon name="newspaper" size={18} />
            <span>Transparência Discente & Resoluções Públicas</span>
          </span>
          <AnimatedClimateTitle tone="light" accessibleHeading="Diário Oficial do CAMBLU">
            DIÁRIO OFICIAL
          </AnimatedClimateTitle>
          <p className="page-hero-desc">
            Registro público das demandas e resoluções selecionadas e anonimizadas pela gestão do CAMBLU. Nomes de
            estudantes e dados sensíveis são ocultados com <code className="eproc-redacted-tag">[REDACTED]</code> para
            preservar a privacidade.
          </p>
          <div className="page-hero-actions" style={{ flexWrap: 'wrap' }}>
            <Link to="/demandas" className="m3-btn m3-btn--gold btn-primary-25d">
              <Icon name="edit_document" size={19} />
              <span>Enviar Nova Demanda</span>
            </Link>
            <Link
              to="/demandas?aba=acompanhar"
              className="m3-btn m3-btn--outlined"
              style={{ color: '#ffffff', borderColor: 'rgb(255 255 255 / 0.34)' }}
            >
              <Icon name="folder_managed" size={19} />
              <span>Acompanhar Meu Processo</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Filtros e Métricas */}
      <search>
        <div className="m3-card" style={{ display: 'grid', gap: '1rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
              <span className="m3-badge m3-badge--blue">
                <Icon name="newspaper" size={15} />
                <span>{publicDiary.length} publicações</span>
              </span>
              <span className="m3-badge m3-badge--success">
                <Icon name="task_alt" size={15} />
                <span>{resolvedCount} resoluções finalizadas</span>
              </span>
            </div>
            <span className="text-muted" style={{ fontSize: '0.84rem' }}>
              Exibindo apenas processos autorizados e anonimizados pela diretoria
            </span>
          </div>

          <div className="grid-two">
            <div className="m3-field">
              <label htmlFor="diary-search">Buscar no Diário Oficial</label>
              <input
                id="diary-search"
                type="search"
                className="m3-input"
                placeholder="Protocolo, assunto, turma ou palavras-chave..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="grid-two">
              <div className="m3-field">
                <label htmlFor="diary-topic">Tópico</label>
                <select
                  id="diary-topic"
                  className="m3-select"
                  value={topicFilter}
                  onChange={(e) => setTopicFilter(e.target.value as DemandTopic | 'all')}
                >
                  <option value="all">Todos os tópicos</option>
                  {DEMAND_TOPICS.map((t) => (
                    <option key={t.topic} value={t.topic}>
                      {t.topic}
                    </option>
                  ))}
                </select>
              </div>

              <div className="m3-field">
                <label htmlFor="diary-status">Situação</label>
                <select
                  id="diary-status"
                  className="m3-select"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'finalizada' | 'em_andamento')}
                >
                  <option value="all">Todas</option>
                  <option value="finalizada">Resolvidas / Finalizadas</option>
                  <option value="em_andamento">Em andamento</option>
                </select>
              </div>
            </div>
          </div>
        </div>
      </search>

      {/* Lista de Publicações */}
      {filteredEntries.length === 0 ? (
        <article className="m3-card" style={{ textAlign: 'center', padding: '2.25rem', display: 'grid', gap: '0.65rem', justifyItems: 'center' }}>
          <Icon name="newspaper" size={40} className="text-muted" />
          <h2 style={{ margin: 0 }}>Nenhuma publicação encontrada</h2>
          <p className="text-muted" style={{ margin: 0, maxInlineSize: '34rem' }}>
            {publicDiary.length === 0
              ? 'Ainda não há processos marcados como públicos pela gestão no Diário Oficial.'
              : 'Nenhum registro corresponde aos filtros aplicados.'}
          </p>
        </article>
      ) : (
        <div style={{ display: 'grid', gap: '1.15rem' }}>
          {filteredEntries.map((entry, idx) => {
            const meta = DEMAND_STATUS_META[entry.status as DemandStatus] || DEMAND_STATUS_META.recebida;
            return (
              <article
                key={entry.id}
                className="m3-card eproc-diary-card m3-motion-stagger"
                style={{ '--stagger-i': Math.min(idx, 6) } as React.CSSProperties}
              >
                <header className="eproc-diary-head">
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }}>
                    <span className="eproc-protocol-chip">
                      <Icon name="gavel" size={15} />
                      <code>{entry.protocolNumber}</code>
                    </span>
                    <span className={`m3-badge m3-badge--${meta.badgeTone}`}>
                      <Icon name={meta.icon} size={14} />
                      <span>{meta.label}</span>
                    </span>
                    <span className={`m3-badge ${entry.topic === 'CAMBLU Mulher' ? 'eproc-badge--mulher' : 'm3-badge--blue'}`}>
                      {entry.topic}
                    </span>
                    {entry.turma && (
                      <span className="m3-badge m3-badge--gold">Turma {entry.turma}</span>
                    )}
                  </div>

                  <time className="text-muted" dateTime={entry.publishedAt} style={{ fontSize: '0.82rem' }}>
                    Publicado em {formatDemandDateTime(entry.publishedAt)}
                  </time>
                </header>

                {entry.subject && (
                  <h2 style={{ margin: 0, fontSize: '1.18rem' }}>
                    {renderWithRedactions(entry.subject)}
                  </h2>
                )}

                <div className="eproc-diary-section">
                  <span className="m3-label-small text-muted">Síntese da Demanda (Anonimizada)</span>
                  <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                    {renderWithRedactions(entry.publicDemandText)}
                  </p>
                </div>

                {entry.publicResolutionText && (
                  <div className="eproc-diary-resolution">
                    <span className="m3-label-small" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: 'var(--md-sys-color-on-success-container)' }}>
                      <Icon name="verified" size={15} />
                      <span>Resolução / Encaminhamento Oficial</span>
                    </span>
                    <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                      {renderWithRedactions(entry.publicResolutionText)}
                    </p>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
