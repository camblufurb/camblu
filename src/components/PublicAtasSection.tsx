import { useMemo, useState } from 'react';
import { Icon } from './Icon';
import { triggerBlobDownload } from '../lib/certificateRenderer';
import { formatShortDatePtBr } from '../lib/abntAtaPdfExporter';
import { MEETING_TYPE_LABELS } from '../lib/minutesService';
import { safeExternalUrl } from '../lib/validators';
import type { PublicMeetingMinute } from '../types/domain';

interface PublicAtasSectionProps {
  atas: PublicMeetingMinute[];
  driveMinutesUrl?: string;
}

function dataUrlPdfToBlob(dataUrl: string): Blob | null {
  try {
    const base64 = dataUrl.split(',')[1] || '';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: 'application/pdf' });
  } catch {
    return null;
  }
}

function openDataUrlPdfInNewTab(dataUrl: string, fallbackFileName: string) {
  const blob = dataUrlPdfToBlob(dataUrl);
  if (!blob) return;
  const blobUrl = URL.createObjectURL(blob);
  const opened = window.open(blobUrl, '_blank');
  if (opened) {
    opened.opener = null;
  } else {
    // Fallback caso o navegador bloqueie a abertura de pop-up
    triggerBlobDownload(blob, fallbackFileName);
  }
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 120_000);
}

export function PublicAtasSection({ atas, driveMinutesUrl }: PublicAtasSectionProps) {
  const [selectedGestaoFilter, setSelectedGestaoFilter] = useState('Todas');

  const gestaoOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const ata of atas) {
      const key = `${ata.gestaoYear}::${ata.gestaoName}`;
      if (!map.has(key)) {
        map.set(key, `${ata.gestaoYear} — ${ata.gestaoName}`);
      }
    }
    return Array.from(map.entries());
  }, [atas]);

  const filteredAtas = useMemo(() => {
    if (selectedGestaoFilter === 'Todas') return atas;
    return atas.filter((a) => `${a.gestaoYear}::${a.gestaoName}` === selectedGestaoFilter);
  }, [atas, selectedGestaoFilter]);

  return (
    <article id="atas-publicadas" className="m3-card" style={{ display: 'grid', gap: '1.15rem' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
        }}
      >
        <div style={{ display: 'grid', gap: '0.2rem' }}>
          <h2 style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Icon name="history_edu" size={24} />
            <span>Catálogo de Atas de Reunião</span>
          </h2>
          <p className="text-muted" style={{ margin: 0 }}>
            Consulte as pautas debatidas em cada reunião e abra a ata oficial completa em PDF (padrão ABNT com assinaturas) em uma nova aba.
          </p>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.55rem' }}>
          {gestaoOptions.length > 1 && (
            <select
              className="m3-select"
              style={{ inlineSize: 'auto' }}
              aria-label="Filtrar atas por gestão"
              value={selectedGestaoFilter}
              onChange={(e) => setSelectedGestaoFilter(e.target.value)}
            >
              <option value="Todas">Todas as gestões ({atas.length})</option>
              {gestaoOptions.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          )}

          {driveMinutesUrl && (
            <a
              href={safeExternalUrl(driveMinutesUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="m3-btn m3-btn--outlined"
              style={{ minBlockSize: '40px' }}
            >
              <Icon name="folder_shared" size={18} />
              <span>Acervo Histórico (Drive)</span>
            </a>
          )}
        </div>
      </div>

      {filteredAtas.length === 0 ? (
        <div
          className="m3-card m3-card--tonal"
          style={{
            padding: '1.35rem',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          <span className="text-muted">
            As novas atas publicadas pela plataforma aparecerão diretamente nesta seção com abertura do PDF em nova página.
          </span>
          {driveMinutesUrl && (
            <a
              href={safeExternalUrl(driveMinutesUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="minutes-btn-blue-25d"
              style={{ minBlockSize: '40px' }}
            >
              <Icon name="open_in_new" size={17} />
              <span>Consultar Pasta de Atas no Drive</span>
            </a>
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: '0.85rem' }}>
          {filteredAtas.map((ata) => {
            const pdfFileName = `ata-${String(ata.ataNumber).padStart(2, '0')}-${ata.meetingDate || ata.gestaoYear}.pdf`;
            const isDataPdf = Boolean(ata.pdfUrl?.startsWith('data:application/pdf'));
            const abonadaCount = (ata.attendanceSummary || []).filter((a) => a.status === 'abonada').length;

            return (
              <section
                key={ata.id}
                className="m3-card m3-card--tonal"
                style={{
                  padding: '1.05rem 1.2rem',
                  display: 'grid',
                  gap: '0.75rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'start',
                    gap: '0.75rem',
                  }}
                >
                  <div style={{ display: 'grid', gap: '0.28rem', flex: '1 1 18rem', minInlineSize: 0 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem' }}>
                      <span
                        className="m3-badge"
                        style={{ background: '#3b82f7', color: '#ffffff', fontSize: '0.72rem' }}
                      >
                        Ata nº {ata.ataNumber} · {MEETING_TYPE_LABELS[ata.meetingType]}
                      </span>
                      <span className="m3-badge">{formatShortDatePtBr(ata.meetingDate)}</span>
                      <span className="m3-badge m3-badge--success">
                        {ata.presentCount} presentes
                      </span>
                      {abonadaCount > 0 && (
                        <span className="m3-badge m3-badge--gold">
                          {abonadaCount} abonada(s)
                        </span>
                      )}
                      {ata.justifiedCount > 0 && (
                        <span className="m3-badge m3-badge--blue">
                          {ata.justifiedCount} justificado(s)
                        </span>
                      )}
                    </div>

                    <h3 style={{ margin: '0.1rem 0 0', fontSize: '1.05rem' }}>{ata.title}</h3>
                    <span className="text-muted" style={{ fontSize: '0.82rem' }}>
                      {ata.gestaoName} ({ata.gestaoYear}) · {ata.location}
                      {ata.startTime ? ` · ${ata.startTime}${ata.endTime ? ` às ${ata.endTime}` : ''}` : ''}
                    </span>
                  </div>

                  {ata.pdfUrl &&
                    (isDataPdf ? (
                      <button
                        type="button"
                        className="minutes-btn-blue-25d"
                        style={{ minBlockSize: '40px', paddingInline: '1.1rem', flexShrink: 0 }}
                        onClick={() => openDataUrlPdfInNewTab(ata.pdfUrl!, pdfFileName)}
                      >
                        <Icon name="open_in_new" size={18} />
                        <span>Abrir PDF da Ata</span>
                      </button>
                    ) : (
                      <a
                        href={safeExternalUrl(ata.pdfUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="minutes-btn-blue-25d"
                        style={{ minBlockSize: '40px', paddingInline: '1.1rem', flexShrink: 0 }}
                      >
                        <Icon name="open_in_new" size={18} />
                        <span>Abrir PDF da Ata</span>
                      </a>
                    ))}
                </div>

                {/* Lista objetiva apenas com os títulos das pautas debatidas (sem preview das discussões) */}
                {ata.agendaSummaries.length > 0 && (
                  <div style={{ display: 'grid', gap: '0.4rem' }}>
                    <span
                      style={{
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        letterSpacing: '0.03em',
                        textTransform: 'uppercase',
                        color: 'var(--md-sys-color-on-surface-variant)',
                      }}
                    >
                      Pautas debatidas ({ata.agendaSummaries.length})
                    </span>
                    <ul
                      style={{
                        margin: 0,
                        paddingInlineStart: '1.25rem',
                        display: 'grid',
                        gap: '0.25rem',
                        fontSize: '0.88rem',
                        color: 'var(--md-sys-color-on-surface)',
                      }}
                    >
                      {ata.agendaSummaries.map((ag) => (
                        <li key={`${ata.id}-pauta-${ag.order}`}>
                          <strong>{ag.title}</strong>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </article>
  );
}
