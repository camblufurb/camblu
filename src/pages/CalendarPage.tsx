import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAppData } from '../context/AppDataContext';
import { Icon } from '../components/Icon';
import { AnimatedClimateTitle } from '../components/AnimatedClimateTitle';
import {
  buildUpcomingCalendarDates,
  type GoogleCalendarEventInput,
} from '../lib/calendarMilestones';
import { API_BASE_URL } from '../lib/firebase';

const GOOGLE_CAL_ADD_URL =
  'https://calendar.google.com/calendar/u/0?cid=Y2FtYmx1ZnVyYkBnbWFpbC5jb20';
const GOOGLE_CAL_EMBED_URL =
  'https://calendar.google.com/calendar/embed?src=camblufurb%40gmail.com&ctz=America%2FSao_Paulo&showTitle=0&showPrint=0';

function escapeIcsValue(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

export function CalendarPage() {
  const { events, editais } = useAppData();
  const [googleEvents, setGoogleEvents] = useState<GoogleCalendarEventInput[]>([]);
  const [loadingGoogle, setLoadingGoogle] = useState(true);
  const [googleSyncWarning, setGoogleSyncWarning] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    const loadGoogleCalendar = async () => {
      setLoadingGoogle(true);
      setGoogleSyncWarning(false);
      try {
        const res = await fetch(`${API_BASE_URL}/calendar/google-events`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as { ok?: boolean; events?: GoogleCalendarEventInput[] };
        if (active && Array.isArray(payload.events)) {
          setGoogleEvents(payload.events);
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (active) setGoogleSyncWarning(true);
      } finally {
        if (active) setLoadingGoogle(false);
      }
    };

    void loadGoogleCalendar();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const agendaItems = useMemo(
    () => buildUpcomingCalendarDates(events, editais, googleEvents, new Date(), 3, GOOGLE_CAL_ADD_URL),
    [events, editais, googleEvents],
  );

  const downloadIcs = () => {
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//CAMBLU FURB//Portal Oficial//PT-BR',
      ...agendaItems.flatMap((item) => {
        const dt = item.date.replace(/-/g, '');
        return [
          'BEGIN:VEVENT',
          `UID:${item.id}@camblu.org`,
          `DTSTART;VALUE=DATE:${dt}`,
          `SUMMARY:${escapeIcsValue(item.title)}`,
          `DESCRIPTION:${escapeIcsValue(`${item.kind} - CAMBLU Medicina FURB`)}`,
          ...(item.location ? [`LOCATION:${escapeIcsValue(item.location)}`] : []),
          'END:VEVENT',
        ];
      }),
      'END:VCALENDAR',
    ];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'calendario-camblu.ics';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className="page-section container m3-reveal" style={{ display: 'grid', gap: '2rem' }}>
      <div className="m3-card m3-card--forest page-hero-card">
        <div className="page-hero-inner">
          <AnimatedClimateTitle tone="light" accessibleHeading="Calendário Acadêmico CAMBLU">
            Calendário
          </AnimatedClimateTitle>
          <p className="page-hero-desc">
            Agenda integrada oficial do CAMBLU (<code>camblufurb@gmail.com</code>) reunindo atividades das 35 ligas
            acadêmicas, eventos do curso e prazos de editais.
          </p>

          <div className="page-hero-actions">
            <a href={GOOGLE_CAL_ADD_URL} target="_blank" rel="noreferrer" className="m3-btn m3-btn--gold btn-primary-25d">
              <Icon name="add_to_queue" size={18} />
              <span>Adicionar ao Google Agenda</span>
            </a>
            <button type="button" className="m3-btn m3-btn--blue" onClick={downloadIcs}>
              <Icon name="download" size={18} />
              <span>Exportar (.ics)</span>
            </button>
          </div>
        </div>
      </div>

      <div className="grid-two">
        <div className="m3-card" style={{ padding: '0.75rem', overflow: 'hidden' }}>
          <iframe
            title="Calendário Oficial do CAMBLU e Ligas Acadêmicas"
            src={GOOGLE_CAL_EMBED_URL}
            style={{ border: 0, inlineSize: '100%', blockSize: '34rem', borderRadius: 'var(--md-sys-shape-corner-md)' }}
            loading="lazy"
          />
        </div>

        <div className="m3-card" style={{ display: 'grid', gap: '0.9rem', alignContent: 'start' }}>
          <div>
            <h2>Próximas Datas</h2>
            <p className="text-muted" style={{ fontSize: '0.84rem' }}>
              Eventos do Google Agenda e marcos oficiais do portal (em destaque), ordenados do mais próximo ao mais
              distante.
            </p>
          </div>

          {agendaItems.length === 0 && !loadingGoogle ? (
            <div className="m3-card m3-card--tonal" style={{ padding: '1rem' }}>
              <span className="text-muted">Nenhuma data próxima encontrada no momento.</span>
            </div>
          ) : (
            <div className="calendar-dates-list">
              {agendaItems.map((item) => {
                if (item.source === 'portal') {
                  const isEdital = item.to === '/editais';
                  return (
                    <Link key={item.id} to={item.to} className="calendar-date-card--portal">
                      <div className="calendar-date-card__head">
                        <div className="calendar-date-card__meta">
                          <span className="calendar-date-card__portal-pill">
                            <Icon name={isEdital ? 'description' : 'event_available'} filled size={14} />
                            <span>{item.kind}</span>
                          </span>
                          <span style={{ color: 'var(--camblu-action-blue)', fontWeight: 680 }}>
                            {item.relativeLabel}
                          </span>
                        </div>
                        <span className="calendar-date-card__date">{item.displayDate}</span>
                      </div>

                      <div className="calendar-date-card__footer">
                        <strong className="calendar-date-card__title">{item.title}</strong>
                        <span style={{ color: 'var(--camblu-action-blue)', display: 'inline-flex', flexShrink: 0 }}>
                          <Icon name="arrow_forward" size={18} />
                        </span>
                      </div>
                    </Link>
                  );
                }

                return (
                  <a
                    key={item.id}
                    href={item.externalUrl || GOOGLE_CAL_ADD_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="calendar-date-card--google"
                  >
                    <div className="calendar-date-card__head">
                      <div className="calendar-date-card__meta text-muted">
                        <Icon name="calendar_today" size={15} />
                        <span>
                          {item.kind} · {item.relativeLabel}
                          {item.timeLabel ? ` · ${item.timeLabel}` : ''}
                        </span>
                      </div>
                      <span className="calendar-date-card__date text-muted">{item.displayDate}</span>
                    </div>

                    <div className="calendar-date-card__footer">
                      <div style={{ display: 'grid', gap: '0.15rem' }}>
                        <strong style={{ fontSize: '0.94rem', fontWeight: 630 }}>{item.title}</strong>
                        {item.location && (
                          <span
                            className="text-muted"
                            style={{ fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}
                          >
                            <Icon name="location_on" size={14} />
                            <span>{item.location}</span>
                          </span>
                        )}
                      </div>
                      <span className="text-muted" style={{ display: 'inline-flex', flexShrink: 0 }}>
                        <Icon name="open_in_new" size={16} />
                      </span>
                    </div>
                  </a>
                );
              })}

              {loadingGoogle && (
                <div aria-label="Carregando eventos do Google Agenda" style={{ display: 'grid', gap: '0.6rem' }}>
                  <div className="calendar-date-skeleton" />
                  <div className="calendar-date-skeleton" />
                </div>
              )}
            </div>
          )}

          {googleSyncWarning && !loadingGoogle && (
            <p className="text-muted" style={{ fontSize: '0.78rem', margin: 0 }}>
              Não foi possível sincronizar a lista do Google Agenda agora; consulte o calendário incorporado ao lado.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
