import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAppData } from '../context/AppDataContext';
import { useToast } from '../components/ToastProvider';
import { ExpandingSearchBar } from '../components/ExpandingSearchBar';
import { Icon } from '../components/Icon';
import { M3Dialog } from '../components/M3Dialog';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import { DEMAND_STATUS_META, DEMAND_TOPICS, formatDemandDateTime } from '../lib/demands';
import { getCanonicalSiteOrigin } from '../lib/validators';
import type { DemandStatus, DemandTopic, PublicDiaryEntry, PublicDiaryEvent } from '../types/domain';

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

function buildDisplayEvents(entry: PublicDiaryEntry): PublicDiaryEvent[] {
  if (Array.isArray(entry.events) && entry.events.length > 0) {
    return [...entry.events].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
  }
  const fallback: PublicDiaryEvent[] = [
    {
      id: `${entry.id}-open`,
      sequence: 1,
      type: 'abertura',
      authorRole: 'solicitante',
      authorLabel: '[REDACTED]',
      title: 'Abertura da Demanda',
      message: entry.publicDemandText,
      resultingStatus: 'recebida',
      createdAt: entry.createdAt,
    },
  ];
  if (entry.publicResolutionText) {
    fallback.push({
      id: `${entry.id}-final`,
      sequence: 2,
      type: 'finalizacao',
      authorRole: 'diretoria',
      authorLabel: 'Diretoria CAMBLU',
      title: 'Resolução / Encaminhamento Oficial',
      message: entry.publicResolutionText,
      resultingStatus: entry.status,
      createdAt: entry.closedAt || entry.updatedAt || entry.publishedAt,
    });
  }
  return fallback;
}

export function OfficialDiaryPage() {
  const { publicDiary } = useAppData();
  const { notify } = useToast();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState('');
  const [topicFilter, setTopicFilter] = useState<DemandTopic | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'finalizada' | 'em_andamento'>('all');
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);

  const protocolFromUrl = useMemo(() => {
    const queryProto = searchParams.get('protocolo');
    if (queryProto) return queryProto;
    const hash = location.hash || '';
    if (hash.startsWith('#processo-')) {
      return decodeURIComponent(hash.slice('#processo-'.length));
    }
    return null;
  }, [searchParams, location.hash]);

  useEffect(() => {
    if (!protocolFromUrl) return;
    const norm = protocolFromUrl.trim().toUpperCase();
    const match = publicDiary.find(
      (entry) =>
        entry.protocolNumber.toUpperCase() === norm ||
        entry.mergedProtocols?.some((p) => p.toUpperCase() === norm),
    );
    if (match) {
      setSelectedEntryId(match.id);
      const anchorEl = document.getElementById(`processo-${match.protocolNumber}`);
      if (anchorEl) {
        anchorEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [protocolFromUrl, publicDiary]);

  const selectedEntry = useMemo(
    () => (selectedEntryId ? publicDiary.find((entry) => entry.id === selectedEntryId) ?? null : null),
    [publicDiary, selectedEntryId],
  );

  const buildAnchoredProcessUrl = (protocolNumber: string) =>
    `${getCanonicalSiteOrigin()}/diario-oficial?protocolo=${encodeURIComponent(protocolNumber)}#processo-${encodeURIComponent(protocolNumber)}`;

  const handleShareDiaryLink = async (entry: PublicDiaryEntry) => {
    const url = buildAnchoredProcessUrl(entry.protocolNumber);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Diário Oficial CAMBLU — ${entry.protocolNumber}`,
          url,
        });
        return;
      } catch {
        // Fallback para cópia na área de transferência
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      notify(`Link com âncora do processo ${entry.protocolNumber} copiado!`);
    } catch {
      notify(`Link do processo: ${url}`, 'info');
    }
  };

  const handleOpenEntry = (entry: PublicDiaryEntry) => {
    setSelectedEntryId(entry.id);
    const next = new URLSearchParams(searchParams);
    next.set('protocolo', entry.protocolNumber);
    setSearchParams(next, { replace: true });
  };

  const handleCloseEntry = () => {
    setSelectedEntryId(null);
    if (searchParams.has('protocolo')) {
      const next = new URLSearchParams(searchParams);
      next.delete('protocolo');
      setSearchParams(next, { replace: true });
    }
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return publicDiary.filter((entry) => {
      if (topicFilter !== 'all' && entry.topic !== topicFilter) return false;
      if (statusFilter === 'finalizada' && entry.status !== 'finalizada') return false;
      if (statusFilter === 'em_andamento' && entry.status === 'finalizada') return false;
      if (!q) return true;
      const eventsText = (entry.events || [])
        .map((ev) => [ev.title, ev.message, ...(ev.requestedItems || [])].join(' '))
        .join(' ');
      const haystack = [
        entry.protocolNumber,
        entry.topic,
        entry.subject || '',
        entry.turma || '',
        entry.publicDemandText,
        entry.publicResolutionText || '',
        eventsText,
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
              <ExpandingSearchBar
                id="diary-search"
                value={searchQuery}
                onChange={setSearchQuery}
                align="start"
                maxWidth="100%"
                placeholder="Protocolo, assunto, turma ou palavras-chave..."
                ariaLabel="Buscar no Diário Oficial"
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
                id={`processo-${entry.protocolNumber}`}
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

                <footer style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.65rem', paddingTop: '0.25rem' }}>
                  <span className="text-muted" style={{ fontSize: '0.82rem' }}>
                    {entry.events && entry.events.length > 0
                      ? `${entry.events.length} movimentação(ões) nos autos públicos`
                      : 'Autos disponíveis para leitura integral'}
                  </span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="m3-btn m3-btn--outlined"
                      onClick={() => void handleShareDiaryLink(entry)}
                      title="Copiar link com âncora direta para este processo"
                    >
                      <Icon name="share" size={18} />
                      <span>Compartilhar link</span>
                    </button>
                    <button
                      type="button"
                      className="m3-btn m3-btn--tonal"
                      onClick={() => handleOpenEntry(entry)}
                    >
                      <Icon name="open_in_full" size={18} />
                      <span>Abrir processo completo</span>
                    </button>
                  </div>
                </footer>
              </article>
            );
          })}
        </div>
      )}

      <M3Dialog
        open={Boolean(selectedEntry)}
        wide
        title={selectedEntry ? `Processo ${selectedEntry.protocolNumber}` : 'Autos do Processo'}
        onClose={handleCloseEntry}
      >
        {selectedEntry && (() => {
          const meta = DEMAND_STATUS_META[selectedEntry.status as DemandStatus] || DEMAND_STATUS_META.recebida;
          const displayEvents = buildDisplayEvents(selectedEntry);
          return (
            <div style={{ display: 'grid', gap: '1.25rem' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                  <span className={`m3-badge m3-badge--${meta.badgeTone}`}>
                    <Icon name={meta.icon} size={14} />
                    <span>{meta.label}</span>
                  </span>
                  <span className={`m3-badge ${selectedEntry.topic === 'CAMBLU Mulher' ? 'eproc-badge--mulher' : 'm3-badge--blue'}`}>
                    {selectedEntry.topic}
                  </span>
                  {selectedEntry.turma && (
                    <span className="m3-badge m3-badge--gold">Turma {selectedEntry.turma}</span>
                  )}
                  {selectedEntry.mergedProtocols && selectedEntry.mergedProtocols.length > 0 && (
                    <span className="m3-badge m3-badge--neutral">
                      <Icon name="merge" size={14} />
                      <span>+{selectedEntry.mergedProtocols.length} unificado(s)</span>
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="m3-btn m3-btn--outlined"
                  onClick={() => void handleShareDiaryLink(selectedEntry)}
                  title="Copiar link com âncora direta para este processo"
                >
                  <Icon name="share" size={17} />
                  <span>Compartilhar link</span>
                </button>
              </div>

              <div className="text-muted" style={{ fontSize: '0.84rem', display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
                <span>Abertura: {formatDemandDateTime(selectedEntry.createdAt)}</span>
                <span>Publicado em: {formatDemandDateTime(selectedEntry.publishedAt)}</span>
                {selectedEntry.closedAt && <span>Concluído em: {formatDemandDateTime(selectedEntry.closedAt)}</span>}
              </div>

              {selectedEntry.subject && (
                <div>
                  <span className="m3-label-small text-muted">Assunto do Processo</span>
                  <h3 style={{ margin: '0.25rem 0 0', fontSize: '1.18rem' }}>
                    {renderWithRedactions(selectedEntry.subject)}
                  </h3>
                </div>
              )}

              <div className="eproc-diary-section">
                <span className="m3-label-small text-muted">Síntese da Demanda (Anonimizada)</span>
                <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                  {renderWithRedactions(selectedEntry.publicDemandText)}
                </p>
              </div>

              {selectedEntry.publicResolutionText && (
                <div className="eproc-diary-resolution">
                  <span className="m3-label-small" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', color: 'var(--md-sys-color-on-success-container)' }}>
                    <Icon name="verified" size={15} />
                    <span>Resolução / Encaminhamento Oficial</span>
                  </span>
                  <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                    {renderWithRedactions(selectedEntry.publicResolutionText)}
                  </p>
                </div>
              )}

              <div style={{ display: 'grid', gap: '0.85rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Icon name="timeline" size={19} />
                    <span>Autos Completos do Processo ({displayEvents.length})</span>
                  </h3>
                </div>

                <ol className="eproc-timeline" aria-label="Linha do tempo pública do processo">
                  {displayEvents.map((ev, idx) => (
                    <li key={ev.id || idx} className="eproc-timeline-item">
                      <span className="eproc-timeline-dot" aria-hidden="true" />
                      <div className="eproc-event-card">
                        <div className="eproc-event-head">
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }}>
                            <span className="m3-badge m3-badge--neutral">#{ev.sequence || idx + 1}</span>
                            <strong>{renderWithRedactions(ev.title || 'Movimentação')}</strong>
                          </div>
                          <time className="text-muted" dateTime={ev.createdAt} style={{ fontSize: '0.8rem' }}>
                            {formatDemandDateTime(ev.createdAt)}
                          </time>
                        </div>

                        <div className="text-muted" style={{ fontSize: '0.82rem' }}>
                          Autor: {renderWithRedactions(ev.authorLabel || '[REDACTED]')}
                        </div>

                        {ev.message && (
                          <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>
                            {renderWithRedactions(ev.message)}
                          </p>
                        )}

                        {ev.requestedItems && ev.requestedItems.length > 0 && (
                          <ul style={{ margin: '0.25rem 0 0', paddingInlineStart: '1.25rem', display: 'grid', gap: '0.25rem' }}>
                            {ev.requestedItems.map((item, itemIdx) => (
                              <li key={itemIdx}>{renderWithRedactions(item)}</li>
                            ))}
                          </ul>
                        )}

                        {ev.dueDate && (
                          <div className="text-muted" style={{ fontSize: '0.82rem' }}>
                            Prazo indicado: {ev.dueDate}
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          );
        })()}
      </M3Dialog>
    </section>
  );
}
